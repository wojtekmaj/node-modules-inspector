import type { ListPackageDependenciesOptions, ListPackageDependenciesRawResult, PackageNodeRaw } from '../../types'
import fs from 'node:fs'
import { load as yamlLoad } from 'js-yaml'
import pLimit from 'p-limit'
import { dirname, join, relative, resolve } from 'pathe'
import { x } from 'tinyexec'
import { CLUSTER_DEP_DEV, CLUSTER_DEP_OPTIONAL, CLUSTER_DEP_PROD } from '../../constants'

interface YarnPackageNode {
  value: string
  children: {
    Version: string
    Dependencies?: {
      descriptor: string
      locator: string
    }[]
  }
}

interface YarnInstallStateEntry {
  locations?: string[]
}

interface PackageManifest {
  name?: string
  version?: string
  private?: boolean
  dependencies?: Record<string, string>
  devDependencies?: Record<string, string>
  optionalDependencies?: Record<string, string>
}

function getLocatorParts(locator: string) {
  const separator = locator.startsWith('@')
    ? locator.indexOf('@', locator.indexOf('/') + 1)
    : locator.indexOf('@')

  if (separator < 0)
    return { name: locator, reference: '' }

  return {
    name: locator.slice(0, separator),
    reference: locator.slice(separator + 1),
  }
}

function normalizeLocator(locator: string) {
  const { name, reference: originalReference } = getLocatorParts(locator)
  let reference = originalReference

  if (reference.startsWith('virtual:')) {
    const hash = reference.indexOf('#')
    if (hash >= 0)
      reference = reference.slice(hash + 1)
  }

  if (
    reference.startsWith('patch:')
    || reference.startsWith('portal:')
    || reference.startsWith('file:')
    || reference.startsWith('link:')
  ) {
    const metaIndex = reference.indexOf('::')
    if (metaIndex >= 0)
      reference = reference.slice(0, metaIndex)
  }

  if (reference.startsWith('npm:'))
    reference = reference.slice(4)

  return `${name}@${reference}`
}

function unwrapPatchLocator(locator: string): string | undefined {
  const { reference } = getLocatorParts(locator)
  if (!reference.startsWith('patch:'))
    return undefined
  const hashIndex = reference.indexOf('#')
  const encoded = hashIndex >= 0 ? reference.slice(6, hashIndex) : reference.slice(6)
  try {
    return normalizeLocator(decodeURIComponent(encoded))
  }
  catch {
    return undefined
  }
}

function lookupLocator<T>(map: Map<string, T>, locator: string): T | undefined {
  const direct = map.get(locator)
  if (direct !== undefined)
    return direct
  const unpatched = unwrapPatchLocator(locator)
  return unpatched ? map.get(unpatched) : undefined
}

function isWorkspaceLocator(locator: string) {
  return getLocatorParts(locator).reference.startsWith('workspace:')
}

async function getYarnVersion(options: ListPackageDependenciesOptions) {
  try {
    const raw = await x('yarn', ['--version'], { throwOnError: true, nodeOptions: { cwd: options.cwd } })
    return raw.stdout.trim()
  }
  catch (err) {
    console.error('Failed to get yarn version')
    console.error(err)
    return undefined
  }
}

async function getNodeLinker(options: ListPackageDependenciesOptions) {
  const raw = await x('yarn', ['config', 'get', 'nodeLinker'], {
    throwOnError: true,
    nodeOptions: { cwd: options.cwd },
  })
  return raw.stdout.trim()
}

function resolveRoot(cwd: string) {
  let current = resolve(cwd)

  while (true) {
    if (fs.existsSync(join(current, 'node_modules', '.yarn-state.yml')))
      return current

    const parent = dirname(current)
    if (parent === current)
      break
    current = parent
  }

  throw new Error('Could not find Yarn\'s node_modules installation state. Run `yarn install` and try again.')
}

async function getDependenciesList(options: ListPackageDependenciesOptions): Promise<YarnPackageNode[]> {
  const args = ['info']
  if (options.monorepo)
    args.push('--all')
  args.push('--recursive', '--json')

  const raw = await x('yarn', args, { throwOnError: true, nodeOptions: { cwd: options.cwd } })
  return raw.stdout
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line) as YarnPackageNode)
}

async function readInstallLocations(root: string) {
  const statePath = join(root, 'node_modules', '.yarn-state.yml')
  const raw = await fs.promises.readFile(statePath, 'utf8')
  const state = yamlLoad(raw) as Record<string, YarnInstallStateEntry> | null

  if (!state || typeof state !== 'object')
    throw new Error(`Failed to parse Yarn installation state at ${statePath}`)

  const locations = new Map<string, string[]>()
  for (const [locator, entry] of Object.entries(state)) {
    if (locator === '__metadata' || !Array.isArray(entry?.locations))
      continue

    const normalized = normalizeLocator(locator)
    const existing = locations.get(normalized) ?? []
    for (const location of entry.locations) {
      const filepath = join(root, location)
      if (!existing.includes(filepath))
        existing.push(filepath)
    }
    if (existing.length) {
      existing.sort((a, b) => a.length - b.length)
      locations.set(normalized, existing)
    }
  }

  return locations
}

function resolveInstallFilepath(
  installLocations: Map<string, string[]>,
  locator: string,
  aliasName?: string,
): string {
  const candidates = lookupLocator(installLocations, locator)
  if (!candidates?.length)
    return ''
  if (aliasName) {
    const suffix = `/node_modules/${aliasName}`
    const match = candidates.find(p => p.endsWith(suffix))
    if (match)
      return match
  }
  return candidates[0]!
}

async function readPackageManifest(filepath: string): Promise<PackageManifest | undefined> {
  try {
    const raw = await fs.promises.readFile(join(filepath, 'package.json'), 'utf8')
    return JSON.parse(raw) as PackageManifest
  }
  catch {
    return undefined
  }
}

function getDependencyClusters(
  workspace: boolean,
  manifest: PackageManifest | undefined,
  dependencyName: string,
  inherited: Iterable<string>,
) {
  if (workspace) {
    if (manifest?.optionalDependencies?.[dependencyName])
      return new Set([CLUSTER_DEP_OPTIONAL])
    if (manifest?.devDependencies?.[dependencyName])
      return new Set([CLUSTER_DEP_DEV])
    return new Set([CLUSTER_DEP_PROD])
  }

  const clusters = new Set(inherited)
  if (manifest?.optionalDependencies?.[dependencyName])
    clusters.add(CLUSTER_DEP_OPTIONAL)
  return clusters
}

export async function listPackageDependencies(
  options: ListPackageDependenciesOptions,
): Promise<ListPackageDependenciesRawResult> {
  const packageManagerVersion = await getYarnVersion(options)
  if (packageManagerVersion) {
    const major = Number.parseInt(packageManagerVersion.split('.')[0] || '', 10)
    if (!Number.isNaN(major) && major < 2) {
      throw new Error(
        `Yarn Classic (v${packageManagerVersion}) is not supported. Node Modules Inspector requires Yarn Berry (v2+) with \`nodeLinker: node-modules\`.`,
      )
    }
  }

  const nodeLinker = await getNodeLinker(options)
  if (nodeLinker !== 'node-modules') {
    throw new Error(
      `Yarn Berry's ${nodeLinker} linker is not supported. Node Modules Inspector requires a physical node_modules tree; set \`nodeLinker: node-modules\` in .yarnrc.yml and run \`yarn install\`.`,
    )
  }

  const root = resolveRoot(options.cwd)
  const [list, installLocations] = await Promise.all([
    getDependenciesList(options),
    readInstallLocations(root),
  ])

  const itemsByLocator = new Map<string, YarnPackageNode>()
  for (const item of list)
    itemsByLocator.set(normalizeLocator(item.value), item)

  const limit = pLimit(10)
  const manifestsByFilepath = new Map<string, PackageManifest | undefined>()
  const uniqueFilepaths = new Set<string>()
  for (const paths of installLocations.values()) {
    for (const filepath of paths)
      uniqueFilepaths.add(filepath)
  }
  await Promise.all(Array.from(uniqueFilepaths, filepath =>
    limit(async () => {
      manifestsByFilepath.set(filepath, await readPackageManifest(filepath))
    })))

  const packages = new Map<string, PackageNodeRaw>()

  function normalize(raw: YarnPackageNode, aliasName?: string): PackageNodeRaw {
    const locator = normalizeLocator(raw.value)
    const workspace = isWorkspaceLocator(raw.value)
    const realName = getLocatorParts(raw.value).name
    const isAlias = !workspace && !!aliasName && aliasName !== realName
    const filepath = resolveInstallFilepath(installLocations, locator, isAlias ? aliasName : undefined)
    const manifest = filepath ? manifestsByFilepath.get(filepath) : undefined

    let name = isAlias ? aliasName! : realName
    if (workspace) {
      if (manifest?.name) {
        name = manifest.name
      }
      else if (filepath) {
        let path = relative(root, filepath)
        if (path === '.')
          path = ''
        const suffix = path.toLowerCase().replace(/[^a-z0-9-]+/g, '_').slice(0, 20)
        name = suffix ? `#workspace-${suffix}` : '#workspace-root'
      }
    }

    const version = manifest?.version || raw.children.Version || '0.0.0'
    const spec = `${name}@${version}`
    const node: PackageNodeRaw = packages.get(spec) || {
      spec,
      name,
      resolvedName: isAlias ? realName : undefined,
      version,
      filepath,
      dependencies: new Set(),
      clusters: new Set(),
      workspace,
    }
    if (manifest?.private)
      node.private = true

    return node
  }

  const visitedMinLevel = new Map<string, number>()
  function traverse(
    raw: YarnPackageNode,
    level: number,
    inheritedClusters: Iterable<string>,
    aliasName?: string,
  ): PackageNodeRaw {
    const node = normalize(raw, aliasName)
    if (!node.workspace) {
      for (const cluster of inheritedClusters)
        node.clusters.add(cluster)
    }

    if (options.traverseFilter?.(node) === false)
      return node

    packages.set(node.spec, node)

    if (level >= options.depth || options.dependenciesFilter?.(node) === false)
      return node

    const visitKey = `${node.spec}:${Array.from(inheritedClusters).sort().join(',')}`
    const prevLevel = visitedMinLevel.get(visitKey)
    if (prevLevel !== undefined && level >= prevLevel)
      return node
    visitedMinLevel.set(visitKey, level)

    const manifest = node.filepath ? manifestsByFilepath.get(node.filepath) : undefined
    for (const dependency of raw.children.Dependencies || []) {
      const locator = normalizeLocator(dependency.locator)
      const child = lookupLocator(itemsByLocator, locator)
      if (!child)
        continue

      const dependencyName = getLocatorParts(dependency.descriptor).name
      const clusters = getDependencyClusters(!!node.workspace, manifest, dependencyName, inheritedClusters)
      const childNode = traverse(child, level + 1, clusters, dependencyName)
      node.dependencies.add(childNode.spec)
    }

    return node
  }

  const workspaces = list.filter(item => isWorkspaceLocator(item.value))
  if (!workspaces.length)
    throw new Error('Failed to find a Yarn workspace in `yarn info` output')

  for (const workspace of workspaces)
    traverse(workspace, 0, [])

  return {
    root,
    packageManager: 'yarn',
    packageManagerVersion,
    packages,
  }
}
