import type { PackageNodeRaw } from './types'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'pathe'
import { afterEach, describe, expect, it } from 'vitest'
import { resolvePackage } from './resolve'

const tempDirs: string[] = []

async function createPackageDir(
  packageJson: Record<string, unknown>,
  files: Record<string, string | null> = {},
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'nmt-resolve-license-'))
  tempDirs.push(dir)
  await writeFile(join(dir, 'package.json'), JSON.stringify(packageJson))
  for (const [name, content] of Object.entries(files)) {
    const target = join(dir, name)
    if (content === null)
      await mkdir(target)
    else
      await writeFile(target, content)
  }
  return dir
}

function createRawNode(filepath: string): PackageNodeRaw {
  return {
    spec: 'test-pkg@1.0.0',
    name: 'test-pkg',
    version: '1.0.0',
    filepath,
    dependencies: new Set(),
    clusters: new Set(),
  }
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

describe('resolvePackage license file fallback', () => {
  it('detects line-wrapped MIT license', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        License: [
          'Copyright (c) 2024 Example',
          '',
          'Permission is hereby granted, free of charge, to any person obtaining a copy',
          'of this software and associated documentation files (the "Software"), to deal',
          'in the Software without restriction, including without limitation the rights',
          'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
          'copies of the Software.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('MIT')
  })

  it('detects line-wrapped BSD-2-Clause license', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        LICENSE: [
          'Copyright (c) 2024 Example',
          '',
          'Redistribution and use in source and binary forms, with or without',
          'modification, are permitted provided that the following conditions are met:',
          '',
          '1. Redistributions of source code must retain the above copyright notice.',
          '2. Redistributions in binary form must reproduce the above copyright notice.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('BSD-2-Clause')
  })

  it('detects line-wrapped BSD-3-Clause license', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        'LICENSE.txt': [
          'Copyright (c) 2024 Example',
          '',
          'Redistribution and use in source and binary forms, with or without',
          'modification, are permitted provided that the following conditions are met:',
          '',
          '1. Redistributions of source code must retain the above copyright notice.',
          '2. Redistributions in binary form must reproduce the above copyright notice.',
          '3. Neither the name of the copyright holder nor the names of its contributors',
          'may be used to endorse or promote products derived from this software without',
          'specific prior written permission.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('BSD-3-Clause')
  })

  it('detects Apache-2.0 license', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        'LICENSE.md': [
          'Apache License',
          'Version 2.0, January 2004',
          'http://www.apache.org/licenses/',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('Apache-2.0')
  })

  it('detects ISC license without an "ISC License" header', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        LICENCE: [
          'Copyright (c) 2024 Example',
          '',
          'Permission to use, copy, modify, and/or distribute this software for any',
          'purpose with or without fee is hereby granted, provided that the above',
          'copyright notice and this permission notice appear in all copies.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('ISC')
  })

  it('distinguishes 0BSD from ISC', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        LICENSE: [
          'Copyright (c) 2024 Example',
          '',
          'Permission to use, copy, modify, and/or distribute this software for any',
          'purpose with or without fee is hereby granted.',
          '',
          'THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('0BSD')
  })

  it('detects LGPL-3.0 without misclassifying as GPL-3.0', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        COPYING: [
          'GNU LESSER GENERAL PUBLIC LICENSE',
          'Version 3, 29 June 2007',
          'This version of the GNU Lesser General Public License incorporates',
          'the terms and conditions of version 3 of the GNU General Public License.',
        ].join('\n'),
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('LGPL-3.0')
  })

  it('detects MPL-2.0 and Unlicense', async () => {
    const mplDir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      { LICENSE: 'Mozilla Public License\nVersion 2.0' },
    )
    const unlicenseDir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      { LICENSE: 'This is free and unencumbered software released into the public domain.' },
    )
    expect((await resolvePackage('pnpm', createRawNode(mplDir), { cwd: mplDir })).resolved.license).toBe('MPL-2.0')
    expect((await resolvePackage('pnpm', createRawNode(unlicenseDir), { cwd: unlicenseDir })).resolved.license).toBe('Unlicense')
  })

  it('ignores NOTICE files and prioritizes LICENSE over COPYING', async () => {
    const noticeOnlyDir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        NOTICE: 'Includes third-party code under Apache License, Version 2.0.',
      },
    )
    expect((await resolvePackage('pnpm', createRawNode(noticeOnlyDir), { cwd: noticeOnlyDir })).resolved.license).toBeUndefined()

    const priorityDir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      {
        COPYING: 'Apache License\nVersion 2.0',
        LICENSE: 'Permission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in the Software without restriction.',
      },
    )
    expect((await resolvePackage('pnpm', createRawNode(priorityDir), { cwd: priorityDir })).resolved.license).toBe('MIT')
  })

  it('does not crash when a directory is named LICENSE', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      { LICENSE: null },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBeUndefined()
  })

  it('returns undefined when no license file exists or text is unrecognized', async () => {
    const emptyDir = await createPackageDir({ name: 'test-pkg', version: '1.0.0' })
    expect((await resolvePackage('pnpm', createRawNode(emptyDir), { cwd: emptyDir })).resolved.license).toBeUndefined()

    const customDir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0' },
      { LICENSE: 'All rights reserved. Proprietary license.' },
    )
    expect((await resolvePackage('pnpm', createRawNode(customDir), { cwd: customDir })).resolved.license).toBeUndefined()
  })

  it('preserves package.json license when already declared', async () => {
    const dir = await createPackageDir(
      { name: 'test-pkg', version: '1.0.0', license: 'Apache-2.0' },
      {
        LICENSE: 'Permission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in the Software without restriction.',
      },
    )
    const resolved = await resolvePackage('pnpm', createRawNode(dir), { cwd: dir })
    expect(resolved.resolved.license).toBe('Apache-2.0')
  })
})
