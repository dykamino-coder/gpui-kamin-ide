import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { NewestFiles, newestPaths } from '@kamin/bridge-host/main/mcp/tools/file-order'
import { globSearch } from './file-system'
import { grepSearch } from './grep-tool'

it('returns the same newest page as a full path sort before and after additional matches', () => {
  const files = Array.from({ length: 4001 }, (_, i) => ({
    path: ['File', 'é', 'a', 'file', 'Я', 'A', '_'][i % 7] + '-' + ((199 * i) % 401),
    mtime: i % 11,
  }))
  for (const limit of [0, 1, 2, 21, 100, 101, 4000, 8000]) {
    const page = new NewestFiles(limit)
    let added = 0
    for (const count of [101, 401, files.length]) {
      for (; added < count; added++) page.add(files[added]!.path, files[added]!.mtime)
      const expected = files.slice(0, count)
        .sort((a, b) => b.mtime - a.mtime || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
        .slice(0, limit || count).map((entry) => entry.path)
      expect(page.paths()).toEqual(expected)
    }
  }
})

it('honors cancellation even for empty and single-file results', async () => {
  const signal = AbortSignal.abort(new Error('cancelled'))
  for (const files of [[], ['one'], ['two', 'three']]) {
    await expect(newestPaths(files, 1, signal)).rejects.toThrow('cancelled')
  }
})

it('keeps the same order for Grep and Glob and reports the full count beyond the displayed page', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-order-'))
  try {
    const files = Array.from({ length: 107 }, (_, i) => path.join(dir, (i % 2 ? 'A' : 'b') + i + '.ts'))
    for (const file of files) {
      fs.writeFileSync(file, 'marker')
      fs.utimesSync(file, 1, 1)
    }
    const expected = files.sort().slice(0, 100)
    const glob = await globSearch({ path: dir, pattern: '**/*.ts' })
    const grep = await grepSearch({ path: dir, pattern: 'marker', output_mode: 'files_with_matches', head_limit: 100 })
    for (const reply of [glob, grep]) {
      expect(reply.isError).not.toBe(true)
      const lines = reply.content[0]?.text?.split('\n') ?? []
      if (reply === grep) expect(lines.shift()).toBe('Found 100 files')
      expect(lines.filter((file) => file.endsWith('.ts')).map((file) => path.normalize(file))).toEqual(expected)
    }
    expect(glob.content[0]?.text).toContain('100 most recently modified of 107 matching files')
    expect(grep.content[0]?.text).toContain('limit: 100')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
