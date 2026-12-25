import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { ConversationContinuation } from './continuation'
import { nativeLogRanges } from './native-segments'
import { commitSwitch } from './switch-commit'
import { deliverSwitchTail } from './switch-tail'
import { planSwitch } from './switch-plan'
import { startSegmentPump } from './running-segment'
import { unifiedLogPath } from './conversation-ref'
import { activeSegment, resetManifestCacheForTests, type ConversationManifest } from './manifest'
import { nativeTranscriptPath } from './native-paths'
import { UnifiedLog } from './unified-log'
import { readLogEntries } from './log-read'
import { readHeldNotices } from '../pty/claude-held-notices'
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
  it('does not inherit own ranges from a lost native ID in the same directory', () => {
    const manifest = {
      segments: [
        { engine: 'codex', settingsDir: '/same', nativeId: 'lost', ownRanges: [{ from: 0, to: 100 }] },
        { engine: 'codex', settingsDir: '/same', nativeId: 'replacement', ownRanges: [{ from: 200, to: 300 }] },
      ],
    } as ConversationManifest
    const target = { engine: 'codex' as const, settingsDir: '/same', nativeId: 'replacement' }
    expect(nativeLogRanges(manifest, target)).toEqual([{ from: 200, to: 300 }])
    expect(nativeLogRanges(manifest, { ...target, previousNativeIds: ['lost'] })).toEqual([
      { from: 0, to: 100 },
      { from: 200, to: 300 },
    ])
  })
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
        const state = (seed + step) % 4 // before text / late native receipt / completed / partial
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
                    content: [{ type: 'text', text: `Shown ${seed}/${step}: ${'x'.repeat(next() % 4431)}` }],
                  },
                },
              ]),
        ]
        if (manifest && state === 1) {
          fs.appendFileSync(file, JSON.stringify(rows[0]) + '\n')
          startSegmentPump(manifest)!.stop()
          const answer = rows[1]!
          const text = (answer.message.content as { text: string }[])[0]!.text
          // The visible stream belongs to Bridge, not to the native CLI ID.
          // Its final native row arrives only after the recovery snapshot.
          UnifiedLog.of(unifiedLogPath(manifest)).append([
            {
              ...answer,
              uuid: `bridge-interrupted-${answer.uuid}`,
              sessionId: `bridge-session-${step}`,
              bridgeRecovery: {
                shownText: text,
                origin: { messageId: answer.message.id!, sourceUuid: answer.uuid!, start: 0, end: text.length },
              },
            } as never,
          ])
        }
        fs.appendFileSync(
          file,
          rows
            .slice(manifest && state === 1 ? 1 : 0)
            .map((row) => JSON.stringify(row) + '\n')
            .join(''),
        )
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
        const switchIds = new Set(
          readLogEntries(log)
            .filter(({ entry }) => (entry as { subtype?: string }).subtype === 'engine_switch')
            .map(({ entry }) => entry.uuid),
        )
        const stripAuthor = (text: string) => text.replace(/^\[(Claude|ChatGPT|Antigravity)(?: \([^)]+\))?\]\n/, '')
        const conversationTurns = (file: string) => turns(file).filter(({ entry }) => !switchIds.has(entry.uuid))
        const content = (file: string) =>
          conversationTurns(file)
            .map(({ entry }) => {
              const value = entry.message!.content
              const raw =
                typeof value === 'string'
                  ? value
                  : value!
                      .filter((b) => b.type === 'text')
                      .map((b) => b.text)
                      .join('')
              return entry.type === 'assistant' ? stripAuthor(raw) : raw
            })
            .join('')
        // Compare literal displayed bytes; a recovery prefix and a native
        // suffix may occupy different rows, but neither may be sent twice.
        const delivered = content(nativeTranscriptPath(source)!)
        const displayed = content(log)
        expect(
          { bytes: Buffer.byteLength(delivered), hash: createHash('sha256').update(delivered).digest('hex') },
          `${seed}/${step} → ${target}`,
        ).toEqual({ bytes: Buffer.byteLength(displayed), hash: createHash('sha256').update(displayed).digest('hex') })
        const actual = conversationTurns(nativeTranscriptPath(source)!)
          .map(({ entry }) => entry.uuid)
          .sort()
        const shown = conversationTurns(log)
          .map(({ entry }) => entry.uuid)
          .sort()
        if (!readLogEntries(log).some(({ entry }) => entry.bridgeRecovery)) expect(actual).toEqual(shown)
        expect(new Set(actual).size).toBe(actual.length)
        // Claude's real continuation store also holds every switch record from the log:
        // in the transcript, or held for the next message when nothing follows it.
        if (target === 'claude') {
          const native = nativeTranscriptPath(source)!
          const nativeUuids = new Set(readLogEntries(native).map(({ entry }) => entry.uuid))
          for (const { uuid } of readHeldNotices(native)) nativeUuids.add(uuid)
          for (const id of switchIds) expect(nativeUuids.has(id)).toBe(true)
        }
      }
    })
  }
})
