import fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { x } from 'tinyexec'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { listPackageDependenciesRaw } from '../../src/agent-entry/list'
import { populateRawResult } from '../../src/graph'
import { resolvePackage } from '../../src/resolve'

vi.mock(import('tinyexec'), () => ({
  x: vi.fn(),
}))

const info = [
  {
    value: 'yarn-test@workspace:.',
    children: {
      Version: '1.0.0',
      Dependencies: [
        { descriptor: 'debug@npm:4.4.0', locator: 'debug@npm:4.4.0' },
        { descriptor: 'tinyexec@npm:0.3.2', locator: 'tinyexec@npm:0.3.2' },
        { descriptor: 'debug-alias@npm:debug@4.4.0', locator: 'debug@npm:4.4.0' },
        {
          descriptor: 'fsevents@npm:~2.3.3',
          locator: 'fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1',
        },
        {
          descriptor: 'local-lib@portal:../local-lib',
          locator: 'local-lib@portal:../local-lib::locator=yarn-test%40workspace%3A.',
        },
        { descriptor: 'missing-opt@npm:1.0.0', locator: 'missing-opt@npm:1.0.0' },
      ],
    },
  },
  {
    value: 'debug@npm:4.4.0',
    children: {
      Version: '4.4.0',
      Dependencies: [
        { descriptor: 'ms@npm:^2.1.3', locator: 'ms@npm:2.1.3' },
      ],
    },
  },
  { value: 'ms@npm:2.1.3', children: { Version: '2.1.3' } },
  { value: 'tinyexec@npm:0.3.2', children: { Version: '0.3.2' } },
  {
    value: 'fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1',
    children: { Version: '2.3.3' },
  },
  {
    value: 'local-lib@portal:../local-lib::locator=yarn-test%40workspace%3A.',
    children: { Version: '0.1.0' },
  },
  { value: 'missing-opt@npm:1.0.0', children: { Version: '1.0.0' } },
]

const options = {
  cwd: '',
  depth: 25,
  monorepo: true,
}

let root: string | undefined

function mockYarnCli(items: unknown[] = info, version = '4.7.0', nodeLinker = 'node-modules') {
  vi.mocked(x).mockImplementation((_command, args = []) => {
    const command = args.join(' ')
    const stdout = command === '--version'
      ? `${version}\n`
      : command === 'config get nodeLinker'
        ? `${nodeLinker}\n`
        : `${items.map(item => JSON.stringify(item)).join('\n')}\n`
    return Promise.resolve({ stdout, stderr: '', exitCode: 0 }) as unknown as ReturnType<typeof x>
  })
}

async function writePackage(filepath: string, manifest: Record<string, unknown>) {
  await fs.mkdir(filepath, { recursive: true })
  await fs.writeFile(join(filepath, 'package.json'), JSON.stringify(manifest), 'utf8')
  await fs.writeFile(join(filepath, 'index.js'), 'export default true\n', 'utf8')
}

beforeEach(async () => {
  vi.mocked(x).mockReset()
  root = await fs.mkdtemp(join(tmpdir(), 'node-modules-tools-yarn-'))
  options.cwd = root
  options.depth = 25
  options.monorepo = true

  await Promise.all([
    writePackage(root, {
      name: 'yarn-test',
      version: '1.0.0',
      private: true,
      dependencies: {
        'debug': '4.4.0',
        'debug-alias': 'npm:debug@4.4.0',
        'local-lib': 'portal:../local-lib',
      },
      devDependencies: { tinyexec: '0.3.2' },
      optionalDependencies: { 'fsevents': '~2.3.3', 'missing-opt': '1.0.0' },
    }),
    writePackage(join(root, 'node_modules/debug'), { name: 'debug', version: '4.4.0', license: 'MIT' }),
    writePackage(join(root, 'node_modules/debug-alias'), { name: 'debug', version: '4.4.0', license: 'MIT' }),
    writePackage(join(root, 'node_modules/ms'), { name: 'ms', version: '2.1.3' }),
    writePackage(join(root, 'node_modules/tinyexec'), { name: 'tinyexec', version: '0.3.2' }),
    writePackage(join(root, 'node_modules/fsevents'), { name: 'fsevents', version: '2.3.3' }),
    writePackage(join(root, 'node_modules/local-lib'), { name: 'local-lib', version: '0.1.0' }),
  ])

  await fs.writeFile(join(root, 'node_modules/.yarn-state.yml'), [
    '__metadata:',
    '  version: 1',
    '  nmMode: classic',
    '',
    '"yarn-test@workspace:.":',
    '  locations:',
    '    - ""',
    '',
    '"debug@virtual:peer-hash#npm:4.4.0":',
    '  locations:',
    '    - "node_modules/debug"',
    '    - "node_modules/debug-alias"',
    '',
    '"ms@npm:2.1.3":',
    '  locations:',
    '    - "node_modules/ms"',
    '',
    '"tinyexec@npm:0.3.2":',
    '  locations:',
    '    - "node_modules/tinyexec"',
    '',
    '"fsevents@patch:fsevents@npm%3A2.3.3#optional!builtin<compat/fsevents>::version=2.3.3&hash=df0bf1":',
    '  locations:',
    '    - "node_modules/fsevents"',
    '',
    '"local-lib@portal:../local-lib::locator=yarn-test%40workspace%3A.":',
    '  locations:',
    '    - "node_modules/local-lib"',
    '',
  ].join('\n'), 'utf8')
})

afterEach(async () => {
  if (root)
    await fs.rm(root, { recursive: true, force: true })
  root = undefined
})

describe('listYarnPackageDependencies', () => {
  it('maps Yarn locators, aliases, patches, portals, and uninstalled optional deps', async () => {
    mockYarnCli()

    const raw = await listPackageDependenciesRaw('yarn', options)

    expect(raw.packageManager).toBe('yarn')
    expect(raw.packageManagerVersion).toBe('4.7.0')

    const workspace = raw.packages.get('yarn-test@1.0.0')
    expect(workspace?.workspace).toBe(true)
    expect(workspace?.private).toBe(true)
    expect(workspace?.dependencies).toEqual(new Set([
      'debug@4.4.0',
      'tinyexec@0.3.2',
      'debug-alias@4.4.0',
      'fsevents@2.3.3',
      'local-lib@0.1.0',
      'missing-opt@1.0.0',
    ]))

    const debug = raw.packages.get('debug@4.4.0')
    expect(debug?.filepath).toBe(join(root!, 'node_modules/debug'))
    expect(debug?.clusters).toContain('dep:prod')
    expect(debug?.dependencies).toContain('ms@2.1.3')

    const alias = raw.packages.get('debug-alias@4.4.0')
    expect(alias?.resolvedName).toBe('debug')
    expect(alias?.filepath).toBe(join(root!, 'node_modules/debug-alias'))
    expect(alias?.clusters).toContain('dep:prod')

    const tinyexec = raw.packages.get('tinyexec@0.3.2')
    expect(tinyexec?.clusters).toContain('dep:dev')

    const fsevents = raw.packages.get('fsevents@2.3.3')
    expect(fsevents?.filepath).toBe(join(root!, 'node_modules/fsevents'))
    expect(fsevents?.clusters).toContain('dep:optional')

    const localLib = raw.packages.get('local-lib@0.1.0')
    expect(localLib?.filepath).toBe(join(root!, 'node_modules/local-lib'))

    const missingOpt = raw.packages.get('missing-opt@1.0.0')
    expect(missingOpt?.filepath).toBe('')
    expect(missingOpt?.clusters).toContain('dep:optional')

    const resolvedDebug = await resolvePackage('yarn', debug!, options)
    expect(resolvedDebug.resolved.license).toBe('MIT')
    expect(resolvedDebug.resolved.installSize?.bytes).toBeGreaterThan(0)

    // Uninstalled optional dep with empty filepath must not read process.cwd()/package.json
    const resolvedMissing = await resolvePackage('yarn', missingOpt!, options)
    expect(resolvedMissing.filepath).toBe('')
    expect(resolvedMissing.resolved.module).toBe('unknown')
    expect(resolvedMissing.resolved.packageJson).toEqual({})

    const populated = populateRawResult(raw)
    expect(populated.packages.get('yarn-test@1.0.0')?.depth).toBe(0)
    expect(populated.packages.get('debug@4.4.0')?.depth).toBe(1)
    expect(populated.packages.get('ms@2.1.3')?.depth).toBe(2)

    expect(x).toHaveBeenCalledWith(
      'yarn',
      ['config', 'get', 'nodeLinker'],
      expect.objectContaining({ throwOnError: true }),
    )
  })

  it('respects options.depth and handles dependency cycles', async () => {
    const cyclicInfo = [
      {
        value: 'yarn-test@workspace:.',
        children: {
          Version: '1.0.0',
          Dependencies: [{ descriptor: 'debug@npm:4.4.0', locator: 'debug@npm:4.4.0' }],
        },
      },
      {
        value: 'debug@npm:4.4.0',
        children: {
          Version: '4.4.0',
          Dependencies: [{ descriptor: 'ms@npm:2.1.3', locator: 'ms@npm:2.1.3' }],
        },
      },
      {
        value: 'ms@npm:2.1.3',
        children: {
          Version: '2.1.3',
          Dependencies: [{ descriptor: 'debug@npm:4.4.0', locator: 'debug@npm:4.4.0' }],
        },
      },
    ]

    mockYarnCli(cyclicInfo)
    const depth0 = await listPackageDependenciesRaw('yarn', { ...options, depth: 0 })
    expect(Array.from(depth0.packages.keys())).toEqual(['yarn-test@1.0.0'])

    const depth1 = await listPackageDependenciesRaw('yarn', { ...options, depth: 1 })
    expect(Array.from(depth1.packages.keys())).toEqual(['yarn-test@1.0.0', 'debug@4.4.0'])

    const full = await listPackageDependenciesRaw('yarn', { ...options, depth: 25 })
    expect(full.packages.get('debug@4.4.0')?.dependencies).toContain('ms@2.1.3')
    expect(full.packages.get('ms@2.1.3')?.dependencies).toContain('debug@4.4.0')
  })

  it('rejects Yarn Classic with an actionable message', async () => {
    mockYarnCli(info, '1.22.22')

    await expect(listPackageDependenciesRaw('yarn', options)).rejects.toThrow(
      'Yarn Classic (v1.22.22) is not supported',
    )
    expect(x).toHaveBeenCalledTimes(1)
  })

  it('rejects Plug\'n\'Play with an actionable message', async () => {
    mockYarnCli(info, '4.7.0', 'pnp')

    await expect(listPackageDependenciesRaw('yarn', options)).rejects.toThrow(
      'set `nodeLinker: node-modules` in .yarnrc.yml and run `yarn install`',
    )
  })

  it('rejects when node_modules/.yarn-state.yml is missing', async () => {
    await fs.rm(join(root!, 'node_modules/.yarn-state.yml'))
    mockYarnCli()

    await expect(listPackageDependenciesRaw('yarn', options)).rejects.toThrow(
      'Run `yarn install` and try again',
    )
  })
})
