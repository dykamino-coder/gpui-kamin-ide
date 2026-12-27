// Same polyfill the entry point loads (the archive module pulls in the proxy).
import { deleteFromLayout } from './delete-conversation.test-support'
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Engine switch at the conversation level: the plan reads only, the commit
// moves the conversation, and the files of every segment are archived,
// restored and deleted with it. Home and the data directory are temporary.

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

import { archiveConversation, ensureSegmentTranscript, restartSegmentFresh } from './segment-restore'
import { commitSwitch } from './switch-commit'
import { deliverOpened } from './switch-delivery'
import { noteSegmentModel, startSegmentPump } from './running-segment'
import { planSwitch, refreshSwitchContext } from './switch-plan'
import { retryNativeDelivery } from './switch-tail'
import { slugDirOf } from './native-paths'
import { takeTurnContext } from './turn-context'
import { unifiedLogPath } from './conversation-ref'
import { activeSegment, loadManifest, resetManifestCacheForTests, saveManifest } from './manifest'
import { conversationSubagentsDirs, segmentSubagentsDir } from './segment-subagents'
import { UnifiedLog } from './unified-log'
import { readLogEntries, wholeLinesEnd } from './log-read'
import { foreignTo } from './native-segments'
import { UnknownEngineError } from '../engine/engines'
import { archivedTranscriptPath } from '../pty/transcript-archive'
import { AntigravityTranscript } from '../pty/antigravity-transcript'
import { CodexNavigationProjection } from '../pty/codex-navigation-projection'
import type { PtySession } from '../types/pty'
import { claudeContinuation } from '../pty/claude-journal'

const NATIVE = '11111111-2222-4333-8444-555555555555'
let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-switch-'))
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})

afterEach(() => {
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const k of ['HOME', 'USERPROFILE'] as const) {
    if (envBefore[k] === undefined) delete process.env[k]
    else process.env[k] = envBefore[k]
  }
  fs.rmSync(home, { recursive: true, force: true })
})

const line = (uuid: string, parentUuid: string | null, type: 'user' | 'assistant', text: string) =>
  JSON.stringify({ type, uuid, parentUuid, message: { role: type, content: text } })

/** A chat that ran on Claude: its settings dir and native transcript. */
function claudeChat() {
  const sessionsDir = path.join(home, '.claude', 'bridge-sessions', 'tok')
  const settingsDir = path.join(sessionsDir, 'chat-1')
  fs.mkdirSync(settingsDir, { recursive: true })
  const native = path.join(slugDirOf(settingsDir), `${NATIVE}.jsonl`)
  fs.mkdirSync(path.dirname(native), { recursive: true })
  fs.writeFileSync(
    native,
    [line('u1', null, 'user', 'The code word is FALCON.'), line('a1', 'u1', 'assistant', 'Noted.')].join('\n') + '\n',
  )
  return { sessionsDir, settingsDir, native }
}

async function planFirst() {
  const chat = claudeChat()
  const plan = (await planSwitch({
    manifest: null,
    sessionsDir: chat.sessionsDir,
    from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: 'claude-haiku-5-5' },
    target: { engine: 'codex', model: 'gpt-6-luna' },
  }))!
  return { chat, plan }
}

describe('engine switch: plan and commit', () => {
  it('preserves the entire prefix manifest even when later segments reuse its native identity and file', async () => {
    const engines = ['claude', 'codex', 'antigravity'] as const
    for (const earlyEngine of engines) {
      for (const shared of [false, true]) {
        for (const selected of [0, 1]) {
          const { plan } = await planFirst()
          const manifest = commitSwitch(plan)
          const template = activeSegment(manifest)
          const all: any[] = []
          const order = [earlyEngine, 'codex', earlyEngine, 'codex'] as const
          manifest.segments = order.map((engine, index) => {
            const file = path.join(home, `${engine}-${index}.jsonl`)
            const entries = Array.from({ length: index === 1 ? 2 : 1 }, (_, turn) => ({
              ...JSON.parse(line(`${index}-${turn}`, null, 'user', `${engine} turn ${index}-${turn}`)),
              turnId: `${index}-${turn}`,
            }))
            fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry) + '\n').join(''))
            const logStart = Buffer.byteLength(all.map((entry) => JSON.stringify(entry) + '\n').join(''))
            all.push(...entries)
            return {
              ...template,
              engine,
              nativeId: `native-${engine}-${index}`,
              settingsDir: path.join(home, engine),
              logStart,
              syncedTo: logStart,
              pump: { file, pos: fs.statSync(file).size },
              nativeDelivery: null,
              pendingContext: null,
            }
          })
          manifest.active = 3
          if (shared) {
            for (const [early, late] of [
              [0, 2],
              [1, 3],
            ]) {
              const prefix = manifest.segments[early!]!
              const suffix = manifest.segments[late!]!
              fs.appendFileSync(prefix.pump.file!, fs.readFileSync(suffix.pump.file!))
              suffix.nativeId = prefix.nativeId
              suffix.pump = { ...prefix.pump, pos: fs.statSync(prefix.pump.file!).size }
            }
          } else {
            // The active resumed thread contains the earlier selected turns too.
            fs.writeFileSync(
              manifest.segments[3]!.pump.file!,
              fs.readFileSync(manifest.segments[1]!.pump.file!, 'utf8') +
                fs.readFileSync(manifest.segments[3]!.pump.file!, 'utf8'),
            )
          }
          // Progress is a transcript watermark, not a chronological segment end.
          for (const segment of manifest.segments) {
            segment.syncedTo = Buffer.byteLength(all.map((entry) => JSON.stringify(entry) + '\n').join(''))
            segment.nativeDelivery = { from: 0, to: segment.syncedTo } as typeof segment.nativeDelivery
          }
          fs.writeFileSync(unifiedLogPath(plan.ref), all.map((entry) => JSON.stringify(entry) + '\n').join(''))
          UnifiedLog.invalidate(unifiedLogPath(plan.ref))
          saveManifest(manifest)
          const before = structuredClone(loadManifest(plan.ref.dir)!)
          const native = activeSegment(manifest).pump.file!
          const projection = new CodexNavigationProjection({ conversation: plan.ref } as PtySession, native, () => {})
          await projection.prepare(`1-${selected}`)
          await projection.apply()
          const remaining = fs
            .readFileSync(unifiedLogPath(plan.ref), 'utf8')
            .trim()
            .split('\n')
            .filter(Boolean)
            .map((entry) => JSON.parse(entry).uuid)
          const cut = all.findIndex((entry) => entry.uuid === `1-${selected}`)
          expect(remaining).toEqual(all.slice(0, cut).map((entry) => entry.uuid))
          const after = loadManifest(plan.ref.dir)!
          expect(after.segments[0]).toEqual(before.segments[0])
          if (selected === 1) expect(after.segments[1]).toEqual(before.segments[1])
          else expect(after.segments[1]!.nativeId).toBeNull()
          expect(after.segments[2]!.nativeId).toBeNull()
          expect(after.segments[3]!.nativeId).toBe(before.segments[3]!.nativeId)
        }
      }
    }
  })
  it('redelivers retained cross-engine context when the first native turn is removed', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    const native = path.join(home, 'first-native.jsonl')
    const first = { ...JSON.parse(line('first-native', null, 'user', 'REMOVE THIS')), turnId: 'first' }
    fs.writeFileSync(native, JSON.stringify(first) + '\n')
    UnifiedLog.of(unifiedLogPath(plan.ref)).append([first])
    activeSegment(manifest).pump = { file: native, pos: fs.statSync(native).size }
    saveManifest(manifest)
    const projection = new CodexNavigationProjection({ conversation: plan.ref } as PtySession, native, () => {})
    await projection.prepare('first')
    await projection.apply()
    expect(takeTurnContext(plan.ref)).toContain('FALCON')
    expect(takeTurnContext(plan.ref)).toBeNull()
  })
  it('delivers only the retained branch after native rewind, replay, and switching back to a previous engine', async () => {
    for (const steerCount of [0, 1, 4]) {
      const { chat, plan } = await planFirst()
      const manifest = commitSwitch(plan)
      const native = path.join(plan.segment.settingsDir, 'codex.jsonl')
      fs.mkdirSync(path.dirname(native), { recursive: true })
      const retained = JSON.parse(line(`keep-${steerCount}`, null, 'user', 'RETAINED original'))
      retained.turnId = 'keep'
      const removed = Array.from({ length: steerCount + 1 }, (_, i) => ({
        ...JSON.parse(line(`discard-${steerCount}-${i}`, retained.uuid, 'user', `REMOVED-${i}`)),
        turnId: 'discard',
      }))
      const expense = { type: 'system', subtype: 'api_usage', uuid: `cost-${steerCount}`, usage: { input_tokens: 42 } }
      fs.writeFileSync(native, [retained, ...removed, expense].map((row) => JSON.stringify(row)).join('\n') + '\n')
      const bridgeOnly = { type: 'system', uuid: `bridge-${steerCount}`, content: 'Bridge-owned record' }
      UnifiedLog.of(unifiedLogPath(plan.ref)).append([retained, ...removed, expense, bridgeOnly])
      activeSegment(manifest).nativeId = `thread-${steerCount}`
      activeSegment(manifest).pump = { file: native, pos: fs.statSync(native).size }
      saveManifest(manifest)
      const reset = vi.fn()
      const replay = vi.fn()
      const projection = new CodexNavigationProjection(
        { conversation: plan.ref, jsonlWatcher: { historyRewritten: replay } } as unknown as PtySession,
        native,
        reset,
      )
      await projection.prepare('discard')
      await projection.apply()
      await projection.apply() // Publication can be retried after a crash; no duplicate prefix.
      expect(replay).toHaveBeenCalledTimes(2)
      expect(fs.readFileSync(native, 'utf8')).not.toContain('REMOVED')
      expect(fs.readFileSync(unifiedLogPath(plan.ref), 'utf8')).toContain('api_usage')
      expect(fs.readFileSync(unifiedLogPath(plan.ref), 'utf8')).toContain('Bridge-owned record')
      expect(manifest.segments[0]!.nativeId).toBe(NATIVE)
      const next = (await planSwitch({
        manifest,
        sessionsDir: chat.sessionsDir,
        from: {
          engine: 'codex',
          nativeId: `thread-${steerCount}`,
          settingsDir: plan.segment.settingsDir,
          model: 'gpt-6-luna',
        },
        target: { engine: 'claude', model: 'claude-haiku-5-5' },
      }))!
      expect(next.continuation.session).toBe('resume')
      commitSwitch(next)
      const received = takeTurnContext(next.ref)
      expect(received).not.toContain('FALCON') // Already in the untouched native Claude session.
      expect(received).toContain('RETAINED original')
      expect(received).not.toContain('REMOVED')
      expect(takeTurnContext(next.ref)).toBeNull()
    }
  })
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'recovers an unknown final cut before cold Resume of %s',
    async (engine) => {
      const { plan } = await planFirst()
      const manifest = commitSwitch(plan)
      const segment = activeSegment(manifest)
      segment.engine = engine
      segment.nativeId = 'native-kept'
      segment.syncedTo = 0
      segment.syncDelivery = null
      segment.nativeDelivery = { from: 0 }
      const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
      await retryNativeDelivery(manifest, { sync })
      expect(sync).toHaveBeenCalledOnce()
      expect(JSON.stringify(sync.mock.calls)).toContain('FALCON')
      expect(segment.syncedTo).toBe(wholeLinesEnd(unifiedLogPath(plan.ref), true))
      expect(segment.nativeDelivery).toBeNull()
      expect(segment.nativeId).toBe('native-kept')
    },
  )

  it('preserves missing interrupted text on the first switch and delivers it back to its original engine', async () => {
    const chat = claudeChat()
    const nativeEnd = fs.statSync(chat.native).size
    const staged = path.join(home, 'staged.jsonl')
    fs.copyFileSync(chat.native, staged)
    const partial = { ...JSON.parse(line('partial', 'a1', 'assistant', 'UNRECORDED PARTIAL')), interruptedByUser: true }
    new UnifiedLog(staged).append([partial])
    const options = {
      manifest: null,
      sessionsDir: chat.sessionsDir,
      from: {
        engine: 'claude',
        nativeId: NATIVE,
        settingsDir: chat.settingsDir,
        model: null,
        transcript: { file: staged, nativeEnd },
      },
      target: { engine: 'codex', model: null },
    } as const
    // Failed starts do not write the native file or a manifest; the retry sees the same text.
    const failed = (await planSwitch(options))!
    const plan = (await planSwitch(options))!
    expect(plan.segment.pendingContext).toContain('UNRECORDED PARTIAL')
    const normalize = (text: string | null | undefined, id: string) =>
      text?.replaceAll(id, 'CHAT').replace(/at \d{4}-\d{2}-\d{2}T[\d:.]+Z/g, 'at TS')
    expect(normalize(plan.segment.pendingContext, plan.ref.id)).toBe(
      normalize(failed.segment.pendingContext, failed.ref.id),
    )
    expect(fs.statSync(chat.native).size).toBe(nativeEnd)
    const manifest = commitSwitch(plan)
    expect(manifest.segments[0]!.pump).toEqual({ file: chat.native, pos: nativeEnd })
    expect(manifest.segments[0]!.ownRanges).toEqual([{ from: 0, to: nativeEnd }])
    const back = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread', settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
      driver: { continuation: claudeContinuation },
    }))!
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    expect(back.segment.pendingContext).toBeNull()
    expect(fs.readFileSync(unifiedLogPath(plan.ref), 'utf8').match(/"uuid":"partial"/g)).toHaveLength(1)
    expect(fs.readFileSync(chat.native, 'utf8').match(/UNRECORDED PARTIAL/g)).toHaveLength(1)
  })

  it('plans without touching the conversation (B1: a failed start changes nothing)', async () => {
    const { chat, plan } = await planFirst()
    expect(plan.existing).toBe(false)
    expect(plan.segment).toMatchObject({ engine: 'codex', model: 'gpt-6-luna', nativeId: null })
    expect(plan.segment.pendingContext).toContain('The code word is FALCON.')
    expect(plan.segment.contextBytes).toBe(Buffer.byteLength(plan.segment.pendingContext!))
    // Nothing written: no manifest, no unified log, no compaction link target.
    expect(fs.existsSync(plan.ref.dir)).toBe(false)
    expect(fs.existsSync(unifiedLogPath(plan.ref))).toBe(false)
    expect(loadManifest(plan.ref.dir)).toBeNull()
    expect(fs.readFileSync(chat.native, 'utf8').split('\n').filter(Boolean)).toHaveLength(2)
  })

  it('an empty chat has nothing to carry', async () => {
    const chat = claudeChat()
    expect(
      await planSwitch({
        manifest: null,
        sessionsDir: chat.sessionsDir,
        from: { engine: 'claude', nativeId: null, settingsDir: chat.settingsDir, model: null },
        target: { engine: 'codex', model: null },
      }),
    ).toBeNull()
  })

  it('commit seeds the log, writes the marker and moves the manifest to the new segment', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    expect(manifest.segments).toHaveLength(2)
    expect(manifest.active).toBe(1)
    expect(manifest.segments[0]).toMatchObject({ engine: 'claude', nativeId: NATIVE, logStart: 0 })
    const log = fs.readFileSync(unifiedLogPath(plan.ref), 'utf8').trim().split('\n')
    expect(log).toHaveLength(3)
    expect(JSON.parse(log[2]!)).toMatchObject({ subtype: 'engine_switch', parentUuid: 'a1', content: '→ GPT-6-Luna' })
    expect(activeSegment(manifest).logStart).toBe(Buffer.byteLength(log.slice(0, 2).join('\n') + '\n'))
  })

  it('a later switch to a new engine carries the whole conversation, both engines included', async () => {
    const { chat, plan } = await planFirst()
    const manifest = commitSwitch(plan)
    UnifiedLog.of(unifiedLogPath(plan.ref)).append([
      JSON.parse(line('c1', null, 'user', 'And the colour is teal.')),
      JSON.parse(line('c2', 'c1', 'assistant', 'Teal, noted.')),
    ])
    const next = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: 'gpt-6-luna' },
      target: { engine: 'antigravity', model: 'fake-google-model' },
    }))!
    expect(next.existing).toBe(true)
    expect(next.continuation).toEqual({ session: 'fresh', delivery: 'block', reason: 'no_native_seed' })
    expect(next.segment.nativeId).toBeNull()
    expect(next.segment.pendingContext).toContain('FALCON')
    expect(next.segment.pendingContext).toContain('teal')
    expect(next.segment.pendingContext).toContain('with\nClaude and ChatGPT')
  })

  it('refuses a manifest with an unknown engine in any segment as it is read, and still deletes it', async () => {
    const { plan } = await planFirst()
    commitSwitch(plan)
    const file = path.join(plan.ref.dir, 'conversation.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    // The inactive first segment names an engine this server does not run.
    stored.segments[0].engine = 'future-engine'
    fs.writeFileSync(file, JSON.stringify(stored))
    const before = fs.readFileSync(file, 'utf8')
    resetManifestCacheForTests()
    expect(() => loadManifest(plan.ref.dir)).toThrow(UnknownEngineError)
    expect(() => loadManifest(plan.ref.dir)).toThrow('Unknown agent engine "future-engine"')
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    // Deleting needs no engine: the conversation's files still go.
    await deleteFromLayout(plan.ref.dir, () => true)
    expect(fs.existsSync(unifiedLogPath(plan.ref))).toBe(false)
  })

  it('reads a segment stored without an engine as legacy Claude', async () => {
    const { plan } = await planFirst()
    commitSwitch(plan)
    const file = path.join(plan.ref.dir, 'conversation.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
    delete stored.segments[0].engine
    fs.writeFileSync(file, JSON.stringify(stored))
    resetManifestCacheForTests()
    expect(loadManifest(plan.ref.dir)!.segments.map((s) => s.engine)).toEqual(['claude', 'codex'])
  })
})

/** Claude A → ChatGPT, which answers one turn with a tool call; then the plan
 *  back to Claude. */
async function planReturn(driver?: Parameters<typeof planSwitch>[0]['driver']) {
  const { chat, plan } = await planFirst()
  const manifest = commitSwitch(plan)
  activeSegment(manifest).nativeId = 'thread-1'
  UnifiedLog.of(unifiedLogPath(plan.ref)).append([
    // Claude was left mid-answer: its last line reached the log after the marker.
    { ...JSON.parse(line('late-own', null, 'assistant', 'CLAUDE-LATE-LINE')), sessionId: NATIVE },
    JSON.parse(line('c1', null, 'user', 'And the colour is teal.')),
    {
      type: 'assistant',
      uuid: 'c2',
      parentUuid: 'c1',
      message: {
        role: 'assistant',
        content: [{ type: 'tool_use', id: 'call_1', name: 'mcp__bridge__Read', input: {} }],
      },
    } as never,
    {
      type: 'user',
      uuid: 'c3',
      parentUuid: 'c2',
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'file body' }] },
    } as never,
    JSON.parse(line('c4', 'c3', 'assistant', 'Teal, noted.')),
  ])
  const back = (await planSwitch({
    manifest,
    sessionsDir: chat.sessionsDir,
    from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: 'gpt-6-luna' },
    target: { engine: 'claude', model: 'claude-haiku-5-5' },
    ...(driver ? { driver } : {}),
  }))!
  return { chat, plan, manifest, back }
}

describe('engine switch: return to the engine its own session', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'retains the %s native session and its compaction for every missing volume',
    async (engine) => {
      for (const compacted of [false, true])
        for (const missing of [0, 50, 5000]) {
          const { chat, plan } = await planFirst()
          const manifest = commitSwitch(plan)
          const prior = manifest.segments[0]!
          prior.engine = engine
          const other = engine === 'codex' ? 'antigravity' : 'codex'
          activeSegment(manifest).engine = other
          activeSegment(manifest).nativeId = 'other-native'
          prior.syncedTo = wholeLinesEnd(unifiedLogPath(plan.ref))
          const nativeText = compacted ? 'NATIVE COMPACTION SUMMARY' : 'native turns'
          fs.writeFileSync(chat.native, nativeText)
          if (missing)
            UnifiedLog.of(unifiedLogPath(plan.ref)).append([
              {
                ...JSON.parse(line('missing', null, 'assistant', 'x'.repeat(missing))),
                engine: other,
                sessionId: 'other-native',
              },
            ])
          const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
          const seed = vi.fn(async () => ({ kind: 'fallback' as const, reason: 'no_native_seed' as const }))
          const driver = {
            continuation: {
              sync,
              seed,
              budget: { tokens: 100, capacity: 100, estimate: (value: unknown) => JSON.stringify(value).length },
            },
          }
          const back = (await planSwitch({
            manifest,
            sessionsDir: chat.sessionsDir,
            from: { engine: other, nativeId: 'other-native', settingsDir: plan.segment.settingsDir, model: null },
            target: { engine, model: 'smaller-model' },
            driver,
          }))!
          expect(back.continuation.session).toBe('resume')
          expect(back.segment.nativeId).toBe(NATIVE)
          expect(back.segment.settingsDir).toBe(chat.settingsDir)
          expect(seed).not.toHaveBeenCalled()
          expect(JSON.stringify(sync.mock.calls)).toContain(missing ? 'x'.repeat(missing) : '')
          expect(JSON.stringify(sync.mock.calls)).not.toContain('FALCON')
          expect(await refreshSwitchContext(back, driver)).toBeNull()
          expect(fs.readFileSync(chat.native, 'utf8')).toBe(nativeText)
        }
    },
  )

  it('continues the earlier native session and hands over only what happened since it left', async () => {
    const { chat, manifest, back } = await planReturn()
    expect(back.segment).toMatchObject({ engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir })
    expect(back.segment.pump).toEqual(manifest.segments[0]!.pump)
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'block', reason: 'no_native_sync' })
    const block = back.segment.pendingContext!
    expect(block).toContain('while you were away')
    expect(block).toContain('teal')
    expect(block).toContain('[mcp__bridge__Read result] file body')
    expect(block).toContain('everything since your last turn')
    // Its own turns are in its native session: not repeated, the late one neither.
    expect(block).not.toContain('FALCON')
    expect(block).not.toContain('CLAUDE-LATE-LINE')
    // The conversation keeps one chain: [claude A][codex][claude A].
    const next = commitSwitch(back)
    expect(next.segments.map((s) => [s.engine, s.nativeId])).toEqual([
      ['claude', NATIVE],
      ['codex', 'thread-1'],
      ['claude', NATIVE],
    ])
    expect(takeTurnContext(back.ref)).toBe(block)
  })

  it('delivers the delta natively through the driver, then sends no block', async () => {
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { manifest, back } = await planReturn({ continuation: { sync } })
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    expect(back.segment.pendingContext).toBeNull()
    const [target, items] = sync.mock.calls[0] as unknown as [{ nativeId: string }, Array<{ entry: { uuid: string } }>]
    expect(target.nativeId).toBe(NATIVE)
    // The codex segment's marker and turns, nothing of Claude's own.
    expect(items.map((i) => i.entry.uuid).filter((u) => /^c\d$/.test(u))).toEqual(['c1', 'c2', 'c3', 'c4'])
    expect(items.some((i) => i.entry.uuid === 'a1' || i.entry.uuid === 'late-own')).toBe(false)
    // Recorded on the native session even before the switch commits.
    const size = fs.statSync(unifiedLogPath(back.ref)).size
    expect(manifest.segments[0]!.syncedTo).toBe(size)
    resetManifestCacheForTests()
    expect(loadManifest(back.ref.dir)!.segments[0]!.syncedTo).toBe(size)
  })

  it('falls back to the delta block with a named reason when the driver fails', async () => {
    const { back } = await planReturn({
      continuation: {
        sync: async () => {
          throw new Error('disk full')
        },
      },
    })
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'block', reason: 'native_sync_failed' })
    expect(back.segment.pendingContext).toContain('teal')
  })

  it('delivers only the switch records when returning with no intervening turns', async () => {
    const { chat, plan } = await planFirst()
    const manifest = commitSwitch(plan)
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    const back = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: null, settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
      driver: { continuation: { sync } },
    }))!
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    expect(back.segment.pendingContext).toBeNull()
    expect(sync).toHaveBeenCalledTimes(1)
    const delivered = (
      sync.mock.calls[0] as unknown as [unknown, Array<{ entry: { type: string; subtype?: string } }>]
    )[1]
    expect(delivered.every((item) => item.entry.type === 'system' && item.entry.subtype === 'engine_switch')).toBe(true)
    expect(delivered).toHaveLength(1)
  })

  it('starts a new session with the whole conversation when the earlier one is gone', async () => {
    const { back } = await planReturn({ prepareSegmentResume: async () => false })
    expect(back.continuation).toEqual({ session: 'fresh', delivery: 'block', reason: 'native_session_gone' })
    expect(back.segment.nativeId).toBeNull()
    expect(back.segment.pendingContext).toContain('FALCON')
    expect(back.segment.pendingContext).toContain('teal')
  })

  it('a later return delivers only what came after the last delivery', async () => {
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { chat, plan, back } = await planReturn({ continuation: { sync } })
    const manifest = commitSwitch(back)
    // Claude A runs again, then the chat goes to ChatGPT and back once more.
    const toCodex = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'codex', model: null },
    }))!
    expect(toCodex.segment).toMatchObject({ nativeId: 'thread-1', settingsDir: plan.segment.settingsDir })
    commitSwitch(toCodex)
    UnifiedLog.of(unifiedLogPath(plan.ref)).append([JSON.parse(line('d1', null, 'user', 'Third: owl.'))])
    sync.mockClear()
    await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
      driver: { continuation: { sync } },
    })
    const items = (sync.mock.calls[0] as unknown as [unknown, Array<{ entry: { uuid: string } }>])[1]
    expect(items.map((i) => i.entry.uuid)).toContain('d1')
    expect(items.map((i) => i.entry.uuid)).not.toContain('c1')
  })

  it("the leaving engine's tail reaches the joining session at its next return (B2)", async () => {
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { chat, plan, back } = await planReturn({ continuation: { sync } })
    const log = UnifiedLog.of(unifiedLogPath(plan.ref))
    const codexLine = (uuid: string, text: string) => ({
      ...JSON.parse(line(uuid, null, 'assistant', text)),
      sessionId: 'thread-1',
      engine: 'codex',
    })
    // ChatGPT was left mid-answer and writes on: once between the plan and
    // the commit, once after the switch marker.
    log.append([codexLine('tail-before', 'CODEX-BEFORE-COMMIT')])
    const manifest = commitSwitch(back)
    log.append([
      codexLine('tail-after', 'CODEX-AFTER-MARKER'),
      { ...JSON.parse(line('own-2', null, 'assistant', 'Claude again.')), sessionId: NATIVE },
    ])
    // Claude A → ChatGPT → Claude A once more.
    const toCodex = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'codex', model: null },
    }))!
    commitSwitch(toCodex)
    sync.mockClear()
    await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
      driver: { continuation: { sync } },
    })
    const uuids = (sync.mock.calls[0] as unknown as [unknown, Array<{ entry: { uuid: string } }>])[1].map(
      (i) => i.entry.uuid,
    )
    expect(uuids).toContain('tail-before')
    expect(uuids).toContain('tail-after')
    // Its own entries and what it was given before do not come again.
    expect(uuids).not.toContain('own-2')
    expect(uuids).not.toContain('c1')
  })

  it("a new session also gets the leaving engine's tail written after its plan read (B2)", async () => {
    const { chat, plan } = await planFirst()
    // Claude writes on after the plan read the chat for ChatGPT's block.
    fs.appendFileSync(chat.native, line('claude-tail', 'a1', 'assistant', 'CLAUDE-AFTER-PLAN') + '\n')
    const manifest = commitSwitch(plan)
    activeSegment(manifest).nativeId = 'thread-1'
    const toClaude = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
    }))!
    commitSwitch(toClaude)
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'codex', model: null },
      driver: { continuation: { sync } },
    })
    const uuids = (sync.mock.calls[0] as unknown as [unknown, Array<{ entry: { uuid: string } }>])[1].map(
      (i) => i.entry.uuid,
    )
    expect(uuids).toContain('claude-tail')
    expect(uuids).not.toContain('a1') // in ChatGPT's first block already
  })

  it("a seeded session also gets the leaving engine's tail written after its plan read (B2)", async () => {
    const chat = claudeChat()
    const seed = vi.fn(async () => ({ kind: 'seeded' as const, nativeId: 'thread-s' }))
    const plan = (await planSwitch({
      manifest: null,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'codex', model: null },
      driver: { continuation: { seed } },
    }))!
    expect(plan.continuation).toEqual({ session: 'fresh', delivery: 'native' })
    // Claude writes on after the plan read the chat for the seed.
    fs.appendFileSync(chat.native, line('claude-tail', 'a1', 'assistant', 'CLAUDE-AFTER-PLAN') + '\n')
    const manifest = commitSwitch(plan)
    commitSwitch(
      (await planSwitch({
        manifest,
        sessionsDir: chat.sessionsDir,
        from: { engine: 'codex', nativeId: 'thread-s', settingsDir: plan.segment.settingsDir, model: null },
        target: { engine: 'claude', model: null },
      }))!,
    )
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'codex', model: null },
      driver: { continuation: { sync } },
    })
    const uuids = (sync.mock.calls[0] as unknown as [unknown, Array<{ entry: { uuid: string } }>])[1].map(
      (i) => i.entry.uuid,
    )
    expect(uuids).toContain('claude-tail')
    expect(uuids).not.toContain('a1') // seeded already
  })

  it('a driver that writes once the session opens: no block in the plan, built only when that write fails', async () => {
    const syncOpen = vi.fn(async () => ({ kind: 'fallback' as const, reason: 'native_sync_failed' as const }))
    const { back } = await planReturn({ continuation: { syncOpen } })
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    expect(back.segment.pendingContext).toBeNull()
    expect(back.segment.contextBytes).toBe(0)
    // The session will hold what the plan read, the same range it is given.
    expect(back.segment.syncedTo).toBeLessThan(back.segment.nativeDelivery!.to!)
    fs.appendFileSync(unifiedLogPath(back.ref), line('after-plan', null, 'user', 'FOREIGN-AFTER-PLAN') + '\n')
    await deliverOpened(back, { syncOpen }, null)
    expect(syncOpen).toHaveBeenCalledTimes(1)
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'block', reason: 'native_sync_failed' })
    expect(back.segment.pendingContext).toContain('teal')
    expect(back.segment.pendingContext).not.toContain('CLAUDE-LATE-LINE')
    expect(back.segment.pendingContext).not.toContain('FOREIGN-AFTER-PLAN')
    expect(back.segment.contextBytes).toBe(Buffer.byteLength(back.segment.pendingContext!))
  })

  it('a driver that writes once the session opens sends no block when the write succeeds', async () => {
    const syncOpen = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { back } = await planReturn({ continuation: { syncOpen } })
    await deliverOpened(back, { syncOpen }, null)
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    expect(back.segment.pendingContext).toBeNull()
  })

  it('an opened session retries a frozen cut and then receives the remaining planned tail', async () => {
    const syncOpen = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { back: initial, manifest, chat, plan } = await planReturn({ continuation: { syncOpen } })
    const range = initial.segment.nativeDelivery!
    const rows = readLogEntries(unifiedLogPath(initial.ref), range.from, range.to)
    const cut = rows.find((item) => item.entry.uuid === 'c1')!
    manifest.segments[0]!.syncDelivery = { from: range.from, to: cut.end, nativeFrom: range.from }
    const back = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: plan.segment.settingsDir, model: null },
      target: { engine: 'claude', model: null },
      driver: { continuation: { syncOpen } },
    }))!
    expect(back.segment.nativeDelivery!.to).toBe(range.to)
    await deliverOpened(back, { syncOpen }, null)
    expect(syncOpen).toHaveBeenCalledTimes(2)
    const ids = syncOpen.mock.calls.map((call) =>
      (call as unknown as [unknown, Array<{ entry: { uuid: string } }>])[1].map((item) => item.entry.uuid),
    )
    expect(ids[0]).toContain('c1')
    expect(ids[0]).not.toContain('c4')
    expect(ids[1]).toEqual(['c2', 'c3', 'c4'])
    expect(back.segment.syncedTo).toBe(range.to)
  })

  it('an engine that cannot continue a native session starts a new one with the whole conversation', async () => {
    const sync = vi.fn(async () => ({ kind: 'delivered' as const }))
    const { back } = await planReturn({ resume: 'unsupported', continuation: { sync } })
    expect(back.continuation).toEqual({ session: 'fresh', delivery: 'block', reason: 'no_native_resume' })
    expect(back.segment.nativeId).toBeNull()
    expect(back.segment.pendingContext).toContain('FALCON')
    expect(sync).not.toHaveBeenCalled()
  })
})

describe('engine switch: first-turn context', () => {
  it('keeps one log through Claude → Antigravity → Claude without changing its format', async () => {
    const chat = claudeChat()
    const plan = (await planSwitch({
      manifest: null,
      sessionsDir: chat.sessionsDir,
      from: { engine: 'claude', nativeId: NATIVE, settingsDir: chat.settingsDir, model: null },
      target: { engine: 'antigravity', model: 'fake-google-model' },
    }))!
    const manifest = commitSwitch(plan)
    const input = path.join(home, 'fake-google-native.jsonl')
    const projection = path.join(slugDirOf(plan.segment.settingsDir), `${NATIVE}.jsonl`)
    // Trajectory steps as agy 1.5.20 writes them (pty/antigravity-steps.ts).
    fs.writeFileSync(
      input,
      '{"step_index":0,"source":"USER_EXPLICIT","type":"USER_INPUT","status":"DONE","content":"continue FALCON"}\n' +
        '{"step_index":1,"source":"MODEL","type":"PLANNER_RESPONSE","status":"DONE","content":"Google answer"}\n',
    )
    new AntigravityTranscript(input, projection, NATIVE, () => {}).drain()
    const pump = startSegmentPump(plan.ref)!
    pump.stop()
    const before = fs.readFileSync(unifiedLogPath(plan.ref), 'utf8')
    expect(before).toContain('Google answer')
    expect(before).toContain('Noted.')
    expect(before).toContain('"engine":"antigravity"')
    const next = (await planSwitch({
      manifest,
      sessionsDir: chat.sessionsDir,
      from: {
        engine: 'antigravity',
        nativeId: NATIVE,
        settingsDir: plan.segment.settingsDir,
        model: 'fake-google-model',
      },
      target: { engine: 'claude', model: null },
    }))!
    commitSwitch(next)
    const after = fs.readFileSync(unifiedLogPath(plan.ref), 'utf8')
    expect(after.startsWith(before)).toBe(true)
    expect(takeTurnContext(plan.ref)).toContain('Google answer')
    expect(loadManifest(plan.ref.dir)!.segments.map((segment) => segment.engine)).toEqual([
      'claude',
      'antigravity',
      'claude',
    ])
    const ids = after
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line).uuid)
    expect(new Set(ids).size).toBe(ids.length)
  })

  it('is handed out once, with the first user turn', async () => {
    const { plan } = await planFirst()
    commitSwitch(plan)
    const first = takeTurnContext(plan.ref)
    expect(first).toContain('<bridge-context>')
    expect(first).toContain('FALCON')
    expect(takeTurnContext(plan.ref)).toBeNull()
    // Persisted: a restarted server does not send it again.
    resetManifestCacheForTests()
    expect(takeTurnContext(plan.ref)).toBeNull()
  })

  it('a segment whose native session is lost starts again with the whole conversation (S6)', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    takeTurnContext(plan.ref)
    activeSegment(manifest).nativeId = 'thread-gone'
    const segment = await restartSegmentFresh(manifest)
    expect(segment.nativeId).toBeNull()
    expect(segment.pump).toEqual({ file: null, pos: 0 })
    expect(takeTurnContext(plan.ref)).toContain('FALCON')
  })

  it('records an in-place model change on the running segment', async () => {
    const { plan } = await planFirst()
    commitSwitch(plan)
    noteSegmentModel(plan.ref, 'gpt-6-sol')
    resetManifestCacheForTests()
    expect(activeSegment(loadManifest(plan.ref.dir)!).model).toBe('gpt-6-sol')
  })
})

describe('engine switch: segment files', () => {
  it('retains old native ownership when compaction or clear changes the native id', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    const segment = activeSegment(manifest)
    const dir = slugDirOf(segment.settingsDir)
    fs.mkdirSync(dir, { recursive: true })
    const first = path.join(dir, 'native-before-clear.jsonl')
    fs.writeFileSync(first, line('old-own', null, 'user', 'own before clear') + '\n')
    const pump = startSegmentPump(plan.ref)!
    try {
      const second = path.join(dir, 'native-after-clear.jsonl')
      fs.writeFileSync(second, line('new-own', null, 'user', 'own after clear') + '\n')
      const later = new Date(fs.statSync(first).mtimeMs + 1000)
      fs.utimesSync(second, later, later)
      pump.flush()
    } finally {
      pump.stop()
    }
    resetManifestCacheForTests()
    const saved = activeSegment(loadManifest(plan.ref.dir)!)
    expect(saved.nativeId).toBe('native-after-clear')
    expect(saved.previousNativeIds).toEqual(['native-before-clear'])
    const items = ['native-before-clear', 'native-after-clear'].map((sessionId, i) => ({
      offset: i,
      end: i + 1,
      entry: {
        type: 'user' as const,
        uuid: `own-${i}`,
        sessionId,
        engine: 'codex' as const,
        message: { role: 'user' as const, content: 'own' },
      },
    }))
    expect(foreignTo({ ...saved, nativeId: saved.nativeId! }, items)).toEqual([])
  })

  it('archives every segment and restores a swept native transcript (S6, INC-2026-0054)', async () => {
    const { chat, plan } = await planFirst()
    commitSwitch(plan)
    await archiveConversation(plan.ref)
    expect(archivedTranscriptPath(NATIVE)).not.toBeNull()
    expect(fs.existsSync(archivedTranscriptPath(plan.ref.id)!)).toBe(true)
    expect(fs.existsSync(archivedTranscriptPath(NATIVE)!)).toBe(true)

    fs.rmSync(chat.native) // the CLI's cleanup swept it
    const first = loadManifest(plan.ref.dir)!.segments[0]!
    expect(await ensureSegmentTranscript(first)).toBe(true)
    expect(fs.readFileSync(chat.native, 'utf8')).toContain('FALCON')
  })

  it('finds sub-agent transcripts under the running segment, not the logical id (S9)', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    expect(segmentSubagentsDir(plan.ref)).toBeNull() // the new segment has no native id yet
    activeSegment(manifest).nativeId = 'native-b'
    expect(segmentSubagentsDir(plan.ref)).toBe(path.join(slugDirOf(plan.segment.settingsDir), 'native-b', 'subagents'))
  })

  it('the child index follows the sub-agents of every segment, not only the running one (K5)', async () => {
    const { plan } = await planFirst()
    const manifest = commitSwitch(plan)
    const [first] = manifest.segments
    activeSegment(manifest).nativeId = 'native-b'
    expect(conversationSubagentsDirs(plan.ref)).toEqual([
      path.join(slugDirOf(first!.settingsDir), first!.nativeId!, 'subagents'),
      path.join(slugDirOf(plan.segment.settingsDir), 'native-b', 'subagents'),
    ])
  })

  it('deletion removes every segment directory, native transcript, archive and the cache (S7)', async () => {
    const { chat, plan } = await planFirst()
    const manifest = commitSwitch(plan)
    fs.mkdirSync(plan.segment.settingsDir, { recursive: true })
    const nativeB = path.join(slugDirOf(plan.segment.settingsDir), 'native-b.jsonl')
    fs.mkdirSync(path.dirname(nativeB), { recursive: true })
    fs.writeFileSync(nativeB, line('b1', null, 'user', 'x') + '\n')
    fs.mkdirSync(path.join(slugDirOf(plan.segment.settingsDir), 'native-b', 'subagents'), { recursive: true })
    activeSegment(manifest).nativeId = 'native-b'
    await archiveConversation(plan.ref)

    const owned = (dir: string) => dir.startsWith(chat.sessionsDir)
    await deleteFromLayout(plan.ref.dir, owned)
    expect(fs.existsSync(chat.native)).toBe(false)
    expect(fs.existsSync(unifiedLogPath(plan.ref))).toBe(false)
    expect(fs.existsSync(nativeB)).toBe(false)
    expect(fs.existsSync(path.join(slugDirOf(plan.segment.settingsDir), 'native-b'))).toBe(false)
    expect(fs.existsSync(plan.segment.settingsDir)).toBe(false)
    expect(fs.existsSync(archivedTranscriptPath(NATIVE)!)).toBe(false)
    expect(fs.existsSync(archivedTranscriptPath(plan.ref.id)!)).toBe(false)
    // The chat's original directory is the first segment's: it goes too.
    expect(fs.existsSync(chat.settingsDir)).toBe(false)
    fs.rmSync(path.join(plan.ref.dir, 'conversation.json'))
    expect(loadManifest(plan.ref.dir)).toBeNull()
  })

  it('deletion never removes a directory it does not own', async () => {
    const { plan } = await planFirst()
    commitSwitch(plan)
    fs.mkdirSync(plan.segment.settingsDir, { recursive: true })
    await deleteFromLayout(plan.ref.dir, () => false)
    expect(fs.existsSync(plan.segment.settingsDir)).toBe(true)
  })
})

it('stops before committing a return switch if the unified size is unknown', async () => {
  const { back } = await planReturn()
  const file = unifiedLogPath(back.ref)
  const before = fs.readFileSync(file)
  const stat = fs.statSync
  const spy = vi.spyOn(fs, 'statSync').mockImplementation(
    new Proxy(stat, {
      apply(target, self, args) {
        if (String(args[0]) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  try {
    expect(() => commitSwitch(back)).toThrow('EIO')
    expect(fs.readFileSync(file)).toEqual(before)
  } finally {
    spy.mockRestore()
  }
})

it('never seeds an existing log again after losing the manifest between plan and commit', async () => {
  const { back } = await planReturn()
  const { manifestPath, forgetManifest, UnreadableManifestError } = await import('./manifest')
  const log = unifiedLogPath(back.ref)
  const before = fs.readFileSync(log)
  forgetManifest(back.ref.dir)
  fs.writeFileSync(manifestPath(back.ref.dir), '{')
  expect(() => commitSwitch(back)).toThrow(UnreadableManifestError)
  expect(fs.readFileSync(log)).toEqual(before)
})

it('refuses to seed a unified log if its single-engine switch history is unreadable', async () => {
  const { plan } = await planFirst()
  const { singleEngineSwitchesPath } = await import('./switch-record')
  const { slugDirOf } = await import('./native-paths')
  const source = path.join(slugDirOf(plan.from.settingsDir), plan.from.nativeId + '.jsonl')
  const file = singleEngineSwitchesPath(source)
  fs.writeFileSync(file, 'keep')
  const read = fs.readFileSync
  const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(
    new Proxy(read, {
      apply(target, self, args) {
        if (String(args[0]) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
        return Reflect.apply(target, self, args)
      },
    }),
  )
  try {
    expect(() => commitSwitch(plan)).toThrow('EIO')
    expect(fs.existsSync(unifiedLogPath(plan.ref))).toBe(false)
  } finally {
    spy.mockRestore()
  }
})
