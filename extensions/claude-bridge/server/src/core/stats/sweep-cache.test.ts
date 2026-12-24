import 'reflect-metadata'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { sweepAll } from './jsonl-sweeper'

// Simulate a stable directory one entry larger than the signature cache.
// Do not create thousands of empty DuckDB transactions just to count misses.
const files = Array.from({ length: 2049 }, (_, i) => ({
  name: i + '.jsonl',
  isFile: () => true,
}))
const queries: string[] = []
vi.mock('../conversation/native-paths', async (original) => ({
  ...(await original<typeof import('../conversation/native-paths')>()),
  projectsDir: () => '.',
}))
vi.mock('./codex-rescan', () => ({ rescanCodexTranscriptsOnce: async () => [] }))
vi.mock('./database/rollup', () => ({
  scheduleRollupDrain: () => undefined,
  markDirtySql: () => ({ sql: '', params: [] }),
}))
vi.mock('./database/lifecycle', () => ({
  getDb: async () => ({
    run: async () => ({ rowsChanged: 0 }),
    runAndReadAll: async (sql: string, [file]: string[] = []) => {
      if (sql.includes('FROM jsonl_offsets')) queries.push(file!)
      return { getRowObjects: () => [] }
    },
  }),
}))
vi.mock('fs/promises', async (original) => {
  const fs = await original<typeof import('fs/promises')>()
  return {
    default: {
      ...fs,
      readdir: async (dir: string) => (dir === '.' ? [{ name: 'slug', isDirectory: () => true }] : files),
      stat: async () => ({ size: 0, mtimeMs: 1 }),
    },
  }
})

it('keeps the highest-priority 2048 signatures across repeated larger scans', async () => {
  expect((await sweepAll()).files).toBe(files.length)
  expect(queries).toHaveLength(files.length)
  queries.length = 0
  expect((await sweepAll()).files).toBe(files.length)
  expect(queries.map((file) => path.basename(file))).toEqual(['2048.jsonl'])

  // A new high-priority file must displace only the lowest-priority entry.
  files.unshift(files.pop()!)
  queries.length = 0
  await sweepAll()
  expect(queries.map((file) => path.basename(file))).toEqual(['2048.jsonl', '2047.jsonl'])
  queries.length = 0
  await sweepAll()
  expect(queries.map((file) => path.basename(file))).toEqual(['2047.jsonl'])
})
