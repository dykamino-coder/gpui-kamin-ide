import 'reflect-metadata'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { tableCost } from '../dashboard/controllers/engine-spend'

// A fast-mode answer costs a multiple of the standard price; the statistics
// have to keep which answers were fast, from both places that see them.
const HOUR_MS = 3_600_000
const timestamp = new Date(Date.now() - HOUR_MS).toISOString()
const usage = { input_tokens: 1000, output_tokens: 2000 }
let dir: string
let lc: typeof import('./database/lifecycle')

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-fast-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('./database/lifecycle')
  await lc.initStatsDb()
  const db = await lc.getDb()
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES ('chat', 'token', 'alice', ?, 0)`,
    [timestamp],
  )
  await (await import('./database/rollup')).startRollupBuild(() => lc.getDb())
})

afterAll(async () => {
  await (await import('./database/rollup')).drainRollup(() => lc.getDb())
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

it('prices fast answers of the transcript and of the proxy at the fast rate', async () => {
  const line = (id: string, speed?: string) => ({
    type: 'assistant',
    uuid: id,
    timestamp,
    message: { id, role: 'assistant', model: 'claude-opus-5-6', content: [], usage: { ...usage, speed } },
  })
  const path = join(dir, 'chat.jsonl')
  mkdirSync(dir, { recursive: true })
  const lines = [line('usual', 'standard'), line('quick', 'fast')]
  writeFileSync(path, lines.map((entry) => JSON.stringify(entry)).join('\n') + '\n')
  await (await import('./jsonl-sweeper')).sweepOneByPath(path)
  const { createProxyUsageRecorder } = await import('./proxy-usage')
  const failed = vi.fn()
  const recorder = createProxyUsageRecorder({ tokenId: 'token', userName: 'alice' }, failed)
  recorder.record({ ...line('side', 'fast'), isSidechain: false } as never)
  recorder.bind('chat')
  const db = await lc.getDb()
  await vi.waitFor(async () => {
    const stored = await db.runAndReadAll('SELECT count(*) FROM proxy_usage')
    expect(Number(stored.getRows()[0]![0])).toBe(1)
  })
  expect(failed).not.toHaveBeenCalled()
  await (await import('./database/rollup')).drainRollup(() => lc.getDb())

  const { userCostRows } = await import('./database/stats-queries')
  const { hourlySpendRows } = await import('./database/engine-costs')
  const usd = (1000 * 4 + 2000 * 20) / 1_000_000
  for (const rows of [
    await userCostRows(db),
    await hourlySpendRows(db, new Date(Date.now() - 2 * HOUR_MS).toISOString()),
  ]) {
    const priced = rows.map((row) => [row.fast, row.input_tokens, tableCost('anthropic', row)])
    expect(priced.sort()).toEqual([
      [false, 1000, expect.closeTo(usd, 9)],
      [true, 2000, expect.closeTo(2 * 2 * usd, 9)],
    ])
  }
})
