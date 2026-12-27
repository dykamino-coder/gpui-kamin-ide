import fs from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { flushStats } from './flush'

let db: string
const run = vi.fn()
vi.mock('./lifecycle', () => ({ getDuckDbPath: () => db, getDb: async () => ({ run }) }))

it('samples the real write-ahead log without a synchronous filesystem call', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'stats-io-'))
  db = join(dir, 'test.duckdb')
  const wal = db + '.wal'
  try {
    const sync = vi.spyOn(fs, 'statSync')
    await flushStats()
    expect(run).not.toHaveBeenCalled()
    await writeFile(wal, 'sample')
    const first = flushStats()
    expect(flushStats()).toBe(first)
    await first
    expect(run).not.toHaveBeenCalled()
    const paused = flushStats()
    expect(flushStats()).toBe(paused)
    await paused
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('CHECKPOINT')
    expect(sync.mock.calls.filter(([file]) => file === wal)).toHaveLength(0)
  } finally {
    vi.restoreAllMocks()
    await rm(dir, { recursive: true, force: true })
  }
})
