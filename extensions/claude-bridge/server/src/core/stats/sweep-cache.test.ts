import 'reflect-metadata'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { sweepAll } from './jsonl-sweeper'

// A history of thousands of transcripts, without thousands of empty DuckDB
// transactions just to count the queries.
const files = Array.from({ length: 5000 }, (_, i) => ({
  name: i + '.jsonl',
  isFile: () => true,
}))
const queries: string[] = []
vi.mock('../conversation/native-paths', async (original) => ({
  ...(await original<typeof import('../conversation/native-paths')>()),
  projectsDir: () => '.',
}))
const writes = vi.hoisted(() => new Map<string, number>())
vi.mock('./database/session-owners', async (original) => ({
  ...(await original<typeof import('./database/session-owners')>()),
  ownerRevision: (id: string) => String(writes.get(id) ?? 0),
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

const asked = async (): Promise<string[]> => {
  queries.length = 0
  expect((await sweepAll()).files).toBe(files.length)
  return queries.map((file) => path.basename(file))
}

it('asks the database only about transcripts that changed, however many there are', async () => {
  expect(await asked()).toHaveLength(files.length)
  expect(await asked()).toEqual([])

  // Another chat got its owner: the rest of the history is not checked again.
  writes.set('4321', 1)
  expect(await asked()).toEqual(['4321.jsonl'])
  expect(await asked()).toEqual([])

  // A transcript that was gone for a while is read as a new one.
  const [gone] = files.splice(7, 1)
  expect(await asked()).toEqual([])
  files.push(gone!)
  expect(await asked()).toEqual(['7.jsonl'])
})
