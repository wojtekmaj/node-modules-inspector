import type { AgentName } from 'package-manager-detector'
import type { PackageJson } from 'pkg-types'
import type { BaseOptions, PackageNode, PackageNodeRaw } from './types'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { open, readdir, readFile } from 'node:fs/promises'
import { join } from 'pathe'
import { resolvePackageJsonFields } from './resolve-json'
import { getPackageInstallSize } from './size'

const MAX_LICENSE_BYTES = 8192

const LICENSE_FILE_PATTERNS = [
  /^licen[cs]e$/i,
  /^licen[cs]e\.(?:md|txt)$/i,
  /^copying(?:\.(?:md|txt))?$/i,
]

const LICENSE_PATTERNS: [RegExp, string][] = [
  [/Apache License,? Version 2\.0/i, 'Apache-2.0'],
  [/Mozilla Public License,? Version 2\.0/i, 'MPL-2.0'],
  [/MIT No Attribution/i, 'MIT-0'],
  [/Permission is hereby granted, free of charge, to any person obtaining a copy.{0,200}without restriction/i, 'MIT'],
  [/Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted,? provided that the above copyright notice/i, 'ISC'],
  [/Permission to use, copy, modify, and(?:\/or)? distribute this software for any purpose with or without fee is hereby granted\./i, '0BSD'],
  [/Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:.+to endorse or promote products derived from this software/i, 'BSD-3-Clause'],
  [/Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:/i, 'BSD-2-Clause'],
  [/GNU AFFERO GENERAL PUBLIC LICENSE,? Version 3/i, 'AGPL-3.0'],
  [/GNU LESSER GENERAL PUBLIC LICENSE,? Version 3/i, 'LGPL-3.0'],
  [/GNU LESSER GENERAL PUBLIC LICENSE,? Version 2\.1/i, 'LGPL-2.1'],
  [/GNU GENERAL PUBLIC LICENSE,? Version 3/i, 'GPL-3.0'],
  [/GNU GENERAL PUBLIC LICENSE,? Version 2/i, 'GPL-2.0'],
  [/This is free and unencumbered software released into the public domain\./i, 'Unlicense'],
  [/CC0 1\.0 Universal/i, 'CC0-1.0'],
  [/Universal Permissive License \(UPL\),? Version 1\.0/i, 'UPL-1.0'],
]

async function detectLicenseFromFile(dir: string): Promise<string | undefined> {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let licenseFile: string | undefined
    for (const pattern of LICENSE_FILE_PATTERNS) {
      licenseFile = entries.find(e => (e.isFile() || e.isSymbolicLink()) && pattern.test(e.name))?.name
      if (licenseFile)
        break
    }
    if (!licenseFile)
      return undefined

    const handle = await open(join(dir, licenseFile), 'r')
    let content: string
    try {
      const buffer = Buffer.alloc(MAX_LICENSE_BYTES)
      const { bytesRead } = await handle.read(buffer, 0, MAX_LICENSE_BYTES, 0)
      content = buffer.toString('utf-8', 0, bytesRead)
    }
    finally {
      await handle.close()
    }

    const normalized = content.replace(/\s+/g, ' ')
    for (const [pattern, spdx] of LICENSE_PATTERNS) {
      if (pattern.test(normalized))
        return spdx
    }
  }
  catch {
    return undefined
  }
}

function nameFromSpec(spec: string): string {
  const atIndex = spec.lastIndexOf('@')
  return atIndex > 0 ? spec.slice(0, atIndex) : spec
}

/**
 * Mark which of `pkg.dependencies` are satisfied via a `peerDependencies`
 * requirement, by cross-referencing the package's own manifest against its
 * already-resolved dependency specs.
 *
 * Must run (as part of {@link resolvePackage}) before {@link populateRawResult},
 * which reads `peerDependencies` to exclude peer edges from `flatDependencies` /
 * `depth` traversal.
 */
function resolvePeerDependencies(pkg: PackageNodeRaw, packageJson: PackageJson): void {
  const peerNames = Object.keys(packageJson.peerDependencies || {})
  if (!peerNames.length)
    return

  const nameToSpec = new Map<string, string>()
  for (const dep of pkg.dependencies)
    nameToSpec.set(nameFromSpec(dep), dep)

  for (const peerName of peerNames) {
    const spec = nameToSpec.get(peerName)
    if (!spec)
      continue
    pkg.peerDependencies ||= new Set()
    pkg.peerDependencies.add(spec)
  }
}

/**
 * Analyze a package node, and return a resolved package node.
 * This function mutates the input package node.
 *
 * - Set `module` to the resolved module type (cjs, esm, dual, faux, none).
 */
export async function resolvePackage(
  _packageManager: AgentName,
  pkg: PackageNodeRaw,
  _options: BaseOptions,
): Promise<PackageNode> {
  const _pkg = pkg as unknown as PackageNode
  if (_pkg.resolved)
    return _pkg

  const path = pkg.filepath ? join(pkg.filepath, 'package.json') : ''
  if (path && existsSync(path)) {
    // In cases like optional dependencies, the package might not be installed.
    const content = await readFile(path, 'utf-8')
    const json = JSON.parse(stripBomTag(content)) as PackageJson

    resolvePeerDependencies(pkg, json)

    const resolved = resolvePackageJsonFields(json)
    if (!resolved.license && pkg.filepath)
      resolved.license = await detectLicenseFromFile(pkg.filepath)

    _pkg.resolved = {
      ...resolved,
      installSize: await getPackageInstallSize(_pkg),
    }
  }
  else {
    _pkg.filepath = ''
    _pkg.resolved = {
      module: 'unknown',
      packageJson: {},
    }
  }
  return _pkg
}

// strip UTF-8 BOM
// copied from https://github.com/vitejs/vite/blob/90f1420430d7eff45c1e00a300fb0edd972ee0df/packages/vite/src/node/utils.ts#L1322
function stripBomTag(content: string): string {
  // eslint-disable-next-line unicorn/number-literal-case
  if (content.charCodeAt(0) === 0xfeff) {
    return content.slice(1)
  }

  return content
}
