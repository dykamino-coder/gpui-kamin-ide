import 'reflect-metadata'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { DuckDBConnection } from '@duckdb/node-api'
import type { ConversationCostTotals, EngineCost } from '@kamin/bridge-contracts/conversation-cost'
import type { PtySession } from '../types/pty'
import { withAgents } from './agents-cost'

const open: PtySession[] = []
vi.mock('./session-core', () => ({ getAllSessions: () => open }))

let dir: string
let db: DuckDBConnection
let lc: typeof import('../stats/database/lifecycle')
let rollup: typeof import('../stats/database/rollup')
let agents: typeof import('./agents-cost')
const now = new Date().toISOString()

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'bridge-agents-cost-'))
  vi.spyOn(process, 'cwd').mockReturnValue(dir)
  vi.resetModules()
  lc = await import('../stats/database/lifecycle')
  rollup = await import('../stats/database/rollup')
  agents = await import('./agents-cost')
  ;(await import('../stats/database/rollup-transaction')).onRollupWritten(agents.readAgentsCost)
  await lc.initStatsDb()
  db = await lc.getDb()
  await rollup.startRollupBuild(async () => db)
}, 60_000)
afterAll(async () => {
  open.length = 0
  await rollup.drainRollup(async () => db)
  await lc.closeDb()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

/** One request of 1M input tokens. */
const request = (id: string, model = 'claude-sonnet-5') =>
  JSON.stringify({
    type: 'assistant',
    uuid: id,
    timestamp: now,
    message: { id: `m-${id}`, model, content: [], usage: { input_tokens: 1_000_000, output_tokens: 0 } },
  }) + '\n'

/** An open chat of `user` whose page is told what its agents spent. */
async function chat(id: string, user: string) {
  await db.run(
    `INSERT INTO session_tokens (session_id, token_id, user_name, created_at, deleted) VALUES (?, 'token', ?, ?, 0)`,
    [id, user, now],
  )
  let file = join(dir, 'project', `${id}.jsonl`)
  const session = { id, jsonlWatcher: { getFilePath: () => file } } as unknown as PtySession
  const seen: EngineCost[][] = []
  agents.showAgentsCost(session, (part) => seen.push(part))
  open.push(session)
  return {
    session,
    seen,
    moveTo: (next: string) => (file = join(dir, 'project', `${next}.jsonl`)),
    agent(name: string, lines: string) {
      const folder = join(dir, 'project', id, 'subagents')
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, `agent-${name}.jsonl`), lines)
    },
  }
}
const spentBy = async (user: string) => {
  const [row] = (
    await db.runAndReadAll('SELECT SUM(input_tokens) AS n FROM stats_user_model WHERE u = ?', [user])
  ).getRowObjects()
  return Number(row!.n)
}

it("shows an agent's usage soon after its chat went on, as its owner's statistics count it", async () => {
  const one = await chat('one', 'alice')
  const other = await chat('other', 'bob')
  one.agent('a', request('a1') + request('a2'))
  agents.agentsCostChanged(one.session)
  await vi.waitFor(() => expect(one.seen.at(-1)).toHaveLength(1), 15_000)
  const [part] = one.seen.at(-1)!
  expect(part).toMatchObject({ engine: 'claude', unpricedTokens: 0 })
  expect(part!.usd).toBeGreaterThan(0)
  expect(await spentBy('alice')).toBe(2_000_000)
  // Another chat's agents are not this one's.
  expect(other.seen.flat()).toEqual([])
})

it('does not give a chat started by /clear the agents of the one before', async () => {
  const before = await chat('before', 'carol')
  before.agent('b', request('b1'))
  agents.agentsCostChanged(before.session)
  await vi.waitFor(() => expect(before.seen.at(-1)).toHaveLength(1), 15_000)
  before.moveTo('after')
  agents.readAgentsCost()
  await vi.waitFor(() => expect(before.seen.at(-1)).toEqual([]), 15_000)
})

it("adds the agents' part to the chat's figure of each engine and names it", () => {
  const own: ConversationCostTotals = { cost: 1, engineCosts: [{ engine: 'codex', usd: 2, unpricedTokens: 5 }] }
  const part: EngineCost[] = [
    { engine: 'claude', usd: 0.5, unpricedTokens: 0, tablePriced: true },
    { engine: 'codex', usd: 0.25, unpricedTokens: 10, tablePriced: true },
  ]
  expect(withAgents(own, part)).toEqual({
    cost: 1.5,
    engineCosts: [{ engine: 'codex', usd: 2.25, unpricedTokens: 15, tablePriced: true }],
    agents: part,
  })
  expect(own.engineCosts[0]!.usd).toBe(2)
  expect(withAgents(own, [])).toBe(own)
})
