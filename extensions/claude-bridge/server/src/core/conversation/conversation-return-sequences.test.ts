import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '../../shared/agent-events'
import type { ConversationContinuation } from './continuation'
import { commitSwitch, deliverSwitchTail, planSwitch, startSegmentPump, unifiedLogPath } from './conversation'
import { activeSegment, resetManifestCacheForTests, type ConversationManifest } from './manifest'
import { nativeTranscriptPath } from './native-paths'
import { readLogEntries, UnifiedLog } from './unified-log'
import { claudeContinuation } from '../pty/claude-journal'
import { repairJsonlTail } from '../pty/jsonl-repair'

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

let home: string
let oldHome: string | undefined
let oldProfile: string | undefined
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-return-sequences-'))
  holder.dataDir = path.join(home, 'data')
  oldHome = process.env.HOME
  oldProfile = process.env.USERPROFILE
  process.env.HOME = process.env.USERPROFILE = home
})
afterEach(() => {
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  if (oldHome === undefined) delete process.env.HOME
  else process.env.HOME = oldHome
  if (oldProfile === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = oldProfile
  fs.rmSync(home, { recursive: true, force: true })
})

const turns = (file: string) =>
  readLogEntries(file).filter(({ entry }) => entry.type === 'user' || entry.type === 'assistant')

// Reference idempotent native stores isolate the conversation protocol from
// Codex/Antigravity RPCs. These JSONL files are test ports, NOT their CLI formats.
const referencePort: ConversationContinuation = {
  openWrite: 'restart',
  async sync(target, items) {
    const file = nativeTranscriptPath(target)!
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!fs.existsSync(file)) fs.writeFileSync(file, '')
    const present = new Set(turns(file).map(({ entry }) => entry.uuid))
    for (const { entry } of items) {
      if ((entry.type !== 'user' && entry.type !== 'assistant') || present.has(entry.uuid)) continue
      fs.appendFileSync(file, JSON.stringify(entry) + '\n')
      present.add(entry.uuid)
    }
    return { kind: 'delivered' }
  },
  async seed(target, items, context) {
    const nativeId = randomUUID()
    await referencePort.sync!({ ...target, nativeId }, items, context)
    return { kind: 'seeded', nativeId }
  },
}

describe('native returns preserve the shown identity set after every switch', () => {
  for (let seed = 1; seed <= 24; seed++) {
    it(`generated sequence ${seed}: three engines, cuts and retried returns`, async () => {
      let random = seed
      const next = () => (random = (Math.imul(random, 1664525) + 1013904223) >>> 0)
      const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']
      const sessionsDir = path.join(home, `sessions-${seed}`)
      const settingsDir = path.join(sessionsDir, 'initial')
      fs.mkdirSync(settingsDir, { recursive: true })
      let source = { engine: 'claude' as AgentEngineId, nativeId: randomUUID() as string, settingsDir, model: null }
      const initial = nativeTranscriptPath(source)!
      fs.mkdirSync(path.dirname(initial), { recursive: true })
      fs.writeFileSync(initial, '')
      let manifest: ConversationManifest | null = null
      let log: string | undefined

      // The forced prefix covers the observed second-return failure; the
      // remaining steps cover other orders and returns to either other engine.
      const targets: AgentEngineId[] = ['codex', 'claude', 'codex', 'claude']
      while (targets.length < 8) {
        const candidates = engines.filter((engine) => engine !== targets.at(-1))
        targets.push(candidates[next() % candidates.length]!)
      }
      for (const [step, target] of targets.entries()) {
        const file = nativeTranscriptPath(source)!
        const parentUuid = turns(file).at(-1)?.entry.uuid ?? null
        const userId = randomUUID()
        const state = (seed + step) % 4 // before text / during text / completed / tool call
        const rows = [
          {
            type: 'user',
            uuid: userId,
            parentUuid,
            sessionId: source.nativeId,
            engine: source.engine,
            message: { role: 'user', content: `Question ${seed}/${step}` },
          },
          ...(state === 0
            ? []
            : [
                {
                  type: 'assistant',
                  uuid: randomUUID(),
                  parentUuid: userId,
                  sessionId: source.nativeId,
                  engine: source.engine,
                  isAbortedMidStream: state !== 2,
                  message: {
                    role: 'assistant',
                    id: `msg_${randomUUID()}`,
                    model: 'claude-sonnet-4-6',
                    stop_reason: state === 2 ? 'end_turn' : null,
                    content:
                      state === 3
                        ? [
                            { type: 'text', text: `Shown ${seed}/${step} before tool` },
                            {
                              type: 'tool_use',
                              id: `toolu_${step}`,
                              name: 'Read',
                              input: { file_path: '/tmp/example' },
                            },
                          ]
                        : [{ type: 'text', text: `Shown ${seed}/${step}: ${'x'.repeat(next() % 4431)}` }],
                  },
                },
              ]),
        ]
        fs.appendFileSync(file, rows.map((row) => JSON.stringify(row) + '\n').join(''))
        if (manifest) {
          const pump = startSegmentPump(manifest)!
          pump.stop() // actual pump persists ownRanges, not a manually supplied exclusion
        }
        const driver = {
          continuation: target === 'claude' ? claudeContinuation : referencePort,
          ...(target === 'claude'
            ? {
                async prepareSegmentResume(segment: Parameters<typeof nativeTranscriptPath>[0]) {
                  await repairJsonlTail(nativeTranscriptPath(segment)!)
                  return true
                },
              }
            : {}),
        }
        const options = { manifest, sessionsDir, from: source, target: { engine: target, model: null }, driver }
        // A failed resume/start repeats preparation and delivery without commit.
        if (manifest?.segments.some((segment) => segment.engine === target)) await planSwitch(options)
        const plan = (await planSwitch(options))!
        manifest = commitSwitch(plan)
        // session-core commits the durable segment, stops the source, then
        // drains its final partial turn through the same native-only port.
        // The fixture's source is already quiescent (the pump above stopped).
        plan.existing = true
        await deliverSwitchTail(plan, driver.continuation, plan.segment.nativeId, true, true)
        expect(plan.segment.nativeDelivery).toBeNull()
        expect(plan.segment.pendingContext).toBeNull()
        log = unifiedLogPath(plan.ref)
        const segment = activeSegment(manifest)
        source = { engine: segment.engine, nativeId: segment.nativeId!, settingsDir: segment.settingsDir, model: null }
        const actual = turns(nativeTranscriptPath(source)!)
          .map(({ entry }) => entry.uuid)
          .sort()
        const shown = turns(log)
          .map(({ entry }) => entry.uuid)
          .sort()
        expect(actual, `${seed}/${step} → ${target}`).toEqual(shown)
        expect(new Set(actual).size).toBe(actual.length)
      }
    })
  }
})
