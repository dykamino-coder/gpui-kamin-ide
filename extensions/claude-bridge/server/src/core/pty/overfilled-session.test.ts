import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { LogItem } from '../conversation/log-read'

const holder = vi.hoisted(() => ({ dataDir: '', written: [] as string[] }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
const taken = (items: readonly LogItem[]) =>
  items.flatMap(({ entry }) => (entry.type === 'system' ? [] : [entry.uuid!]))
const driver = {
  // Compacts at 86,206 tokens: a session is kept up to 68,965 of them and a new one starts with 43,103.
  nativeCapacity: async () => ({
    windowTokens: 120_000,
    reserveTokens: 20_000,
    requestInputLimitTokens: null,
    compact: 'command' as const,
    automaticCompaction: 'unproven' as const,
    source: 'catalog' as const,
  }),
  continuation: {
    budget: { tokens: 100_000, estimate: (content: unknown) => Math.round(JSON.stringify(content ?? '').length / 4) },
    sync: async (_: unknown, items: readonly LogItem[]) => {
      holder.written.push(...taken(items))
      return { kind: 'delivered' as const }
    },
    seed: async (_: unknown, items: readonly LogItem[]) => {
      holder.written = taken(items)
      return { kind: 'seeded' as const, nativeId: '99999999-2222-4333-8444-555555555555' }
    },
  },
}
vi.mock('./engine-drivers', () => ({ engineDriver: () => driver }))

import { unifiedLogPath } from '../conversation/conversation-ref'
import { heldContext } from '../conversation/held-context'
import { loadManifest, resetManifestCacheForTests } from '../conversation/manifest'
import { slugDirOf } from '../conversation/native-paths'
import { healOverfilled } from '../conversation/segment-heal'
import { commitSwitch } from '../conversation/switch-commit'
import { planSwitch } from '../conversation/switch-plan'
import { UnifiedLog } from '../conversation/unified-log'
import { resetConversationSyncForTests, syncConversation } from './conversation-sync'

const NATIVE = '11111111-2222-4333-8444-555555555555'
let home = ''

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-overfilled-'))
  holder.dataDir = path.join(home, 'data')
  holder.written = []
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})
afterEach(() => {
  resetConversationSyncForTests()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

const work = (uuid: string, tokens = 10) =>
  ({ type: 'user', uuid, parentUuid: null, message: { role: 'user', content: 'x'.repeat(tokens * 4) } }) as never
/** An answer after which the engine counted 40,000 tokens in its context. */
const answer = (uuid: string) =>
  ({
    type: 'assistant',
    uuid,
    parentUuid: null,
    sessionId: NATIVE,
    message: {
      role: 'assistant',
      content: 'done',
      usage: { input_tokens: 10, cache_read_input_tokens: 39_900, output_tokens: 90 },
    },
  }) as never

/** A chat of `waiting`, which holds 40,000 tokens, now run by another engine. */
async function awayFrom(waiting: AgentEngineId) {
  const sessionsDir = path.join(home, '.claude', 'bridge-sessions', 'tok')
  const settingsDir = path.join(sessionsDir, 'chat-1')
  const native = path.join(slugDirOf(settingsDir), `${NATIVE}.jsonl`)
  fs.mkdirSync(path.dirname(native), { recursive: true })
  fs.writeFileSync(native, [work('first'), answer('own')].map((row) => JSON.stringify(row)).join('\n') + '\n')
  const other = waiting === 'codex' ? 'antigravity' : 'codex'
  const plan = (await planSwitch({
    manifest: null,
    sessionsDir,
    from: { engine: waiting, nativeId: NATIVE, settingsDir, model: null },
    target: { engine: other, model: null },
    driver,
  }))!
  const manifest = commitSwitch(plan)
  holder.written = []
  const back = () =>
    planSwitch({
      manifest: loadManifest(plan.ref.dir),
      sessionsDir,
      from: { engine: other, nativeId: plan.segment.nativeId, settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: waiting, model: null },
      driver,
    })
  return { ref: plan.ref, manifest, back, log: UnifiedLog.of(unifiedLogPath(plan.ref)) }
}

const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']

it.each(engines)('writes the work of the others into a waiting session while it has room: %s', async (engine) => {
  const { ref, back, log } = await awayFrom(engine)
  log.append([work('more', 20_000)])
  await syncConversation(ref)
  expect(holder.written).toEqual(['more'])
  expect((await back())!.continuation.session).toBe('resume')
})

it.each(engines)(
  'stops before a waiting session would compact at once and returns to a new one: %s',
  async (engine) => {
    const { ref, back, log } = await awayFrom(engine)
    log.append([work('old', 30_000), work('new', 20_000)])
    await syncConversation(ref)
    expect(holder.written).toEqual([])
    const plan = (await back())!
    expect(plan.continuation.session).toBe('fresh')
    expect(plan.segment.nativeId).not.toBe(NATIVE)
    expect(holder.written).toEqual(['new'])
    expect(plan.segment.historyBoundary).toContain('earlier messages')
  },
)

it.each(engines)('opens a chat an earlier version overfilled in a new session: %s', async (engine) => {
  const { ref, manifest, back, log } = await awayFrom(engine)
  const plan = (await back())!
  commitSwitch(plan)
  log.append([work('old', 60_000), work('new', 20_000)])
  holder.written = []
  const chat = loadManifest(ref.dir)!
  const segments = chat.segments.length
  const healed = await healOverfilled(chat, driver)
  expect(healed.nativeId).not.toBe(NATIVE)
  expect(holder.written).toEqual(['new'])
  resetManifestCacheForTests()
  const saved = loadManifest(ref.dir)!
  expect(saved.segments).toHaveLength(segments + 1)
  expect(saved.segments[saved.active]!.nativeId).toBe(healed.nativeId)
  // Nothing is left to heal the next time.
  expect((await healOverfilled(saved, driver)).nativeId).toBe(healed.nativeId)
  expect(manifest.id).toBe(saved.id)
})

it('finds the last report of an engine at the end of a long part', async () => {
  const { manifest, log } = await awayFrom('claude')
  log.append([work('more', 1_000)])
  const query = {
    log: log.file,
    manifest,
    index: 0,
    to: log.size(),
    source: { conversationId: manifest.id, engine: 'codex' as const, target: 'claude' as const, model: null },
    estimate: driver.continuation.budget.estimate,
  }
  const whole = await heldContext(query)
  expect(whole).toMatchObject({ reported: 40_000 })
  for (const lookback of [1, 200, 100_000])
    expect(await heldContext({ ...query, lookback })).toMatchObject(
      whole.added ? { reported: 40_000, added: whole.added } : {},
    )
})
