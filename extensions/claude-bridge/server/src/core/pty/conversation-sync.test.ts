import 'reflect-metadata'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ContinuationOutcome } from '../conversation/continuation'
import { serialized } from '../conversation/write-queue'

const holder = vi.hoisted(() => ({
  dataDir: '',
  sync: vi.fn<(...args: unknown[]) => Promise<ContinuationOutcome>>(),
  inputLimit: null as number | null,
  budget: {
    tokens: 100_000,
    estimate: (content: unknown) =>
      Math.round((typeof content === 'string' ? content : JSON.stringify(content ?? '')).length / 4),
  },
}))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('./engine-drivers', () => ({
  engineDriver: (engine: string) => ({
    continuation: { sync: holder.sync, budget: holder.budget, batchUntilReply: engine === 'codex' },
    nativeCapacity: async () => ({
      windowTokens: null,
      reserveTokens: 20_000,
      requestInputLimitTokens: holder.inputLimit,
    }),
  }),
}))

import { CodexTranscriptProjector } from '../codex/transcript'
import type { PtySession } from '../types/pty'
import { carryHeldNotices } from './claude-held-notices'
import { claudeContinuation } from './claude-journal'
import { peekModelSwitchNote } from './model-switch-note'
import { exceedsContext } from '../conversation/context-cost'
import { commitSwitch } from '../conversation/switch-commit'
import { deliverOpened } from '../conversation/switch-delivery'
import { deliverSwitchTail } from '../conversation/switch-tail'
import { planSwitch } from '../conversation/switch-plan'
import { slugDirOf } from '../conversation/native-paths'
import { unifiedLogPath } from '../conversation/conversation-ref'
import {
  activeSegment,
  loadManifest,
  resetManifestCacheForTests,
  saveManifest,
  type ConversationManifest,
} from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import { MediaUnavailable } from '../conversation/media'
import { prepareMessageFile } from './message-file'
import {
  holdConversationSync,
  noteRetiring,
  resetConversationSyncForTests,
  scheduleConversationSync,
  syncConversation,
} from './conversation-sync'

v8.setFlagsFromString('--expose-gc')
const collect = vm.runInNewContext('gc') as () => void
const NATIVE = '11111111-2222-4333-8444-555555555555'
let home = ''
// The conversation the test runs, held the way its live session's pump holds
// it. The shared manifest lives only while something holds it: a sync reads an
// unheld one from disk again, and the fixture's unsaved edits and the segment
// objects the test checks would then belong to a copy a GC already dropped.
const running = new Set<ConversationManifest>()
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sync-'))
  holder.dataDir = path.join(home, 'data')
  holder.sync.mockReset()
  holder.inputLimit = null
  holder.sync.mockResolvedValue({ kind: 'delivered' })
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})

afterEach(() => {
  running.clear()
  resetConversationSyncForTests()
  vi.useRealTimers()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const k of ['HOME', 'USERPROFILE'] as const) {
    if (envBefore[k] === undefined) delete process.env[k]
    else process.env[k] = envBefore[k]
  }
  fs.rmSync(home, { recursive: true, force: true })
})

const line = (uuid: string, type: 'user' | 'assistant', text: string) => ({
  type,
  uuid,
  parentUuid: null,
  message: { role: type, content: text },
})

async function codexRunning() {
  const sessionsDir = path.join(home, '.claude', 'bridge-sessions', 'tok')
  const settingsDir = path.join(sessionsDir, 'chat-1')
  const native = path.join(slugDirOf(settingsDir), `${NATIVE}.jsonl`)
  fs.mkdirSync(path.dirname(native), { recursive: true })
  fs.writeFileSync(native, JSON.stringify(line('u1', 'user', 'The code word is FALCON.')) + '\n')
  const plan = (await planSwitch({
    manifest: null,
    sessionsDir,
    from: { engine: 'claude', nativeId: NATIVE, settingsDir, model: null },
    target: { engine: 'codex', model: null },
  }))!
  const manifest = commitSwitch(plan)
  running.add(manifest)
  activeSegment(manifest).nativeId = 'thread-1'
  return { ref: plan.ref, settingsDir, manifest, log: UnifiedLog.of(unifiedLogPath(plan.ref)) }
}

const uuids = (call = holder.sync.mock.calls.at(-1)!) =>
  (call[1] as Array<{ entry: { uuid: string; type: string } }>)
    .filter((i) => i.entry.type !== 'system') // the switch marker
    .map((i) => i.entry.uuid)

/** Let the time go by; a sync that starts meanwhile reads real files. */
async function pass(ref: { id: string }, ms: number) {
  for (let left = ms; left > 0; left -= 1000) {
    await vi.advanceTimersByTimeAsync(Math.min(left, 1000))
    await serialized(ref.id, async () => {})
  }
}

/** Bytes of `file` read since. */
function countReads(file: string) {
  const open = fsp.open.bind(fsp)
  const spy = vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
    const fd = await open(...args)
    if (String(args[0]) !== file) return fd
    const read = fd.read.bind(fd) as (...a: unknown[]) => Promise<{ bytesRead: number }>
    fd.read = (async (...a: unknown[]) => {
      const got = await read(...a)
      counted.bytes += got.bytesRead
      return got
    }) as typeof fd.read
    return fd
  })
  const counted = { bytes: 0, restore: () => spy.mockRestore() }
  return counted
}

describe('background sync of the other engines', () => {
  it.each(['background', 'immediate', 'fallback'])(
    'carries an isolated compaction back to the same conversation exactly once (%s)',
    async (route) => {
      const { ref, settingsDir, manifest, log } = await codexRunning()
      const idle = manifest.segments[0]!
      idle.syncedTo = log.size()
      saveManifest(manifest)
      if (route === 'fallback') holder.sync.mockResolvedValue({ kind: 'fallback', reason: 'native_sync_failed' })
      else
        holder.sync.mockImplementation(claudeContinuation.sync as (...args: unknown[]) => Promise<ContinuationOutcome>)
      // The preceding exchange is already synced. Only the opaque boundary arrived.
      const projector = new CodexTranscriptProjector(settingsDir)
      const threadId = 'thread-1'
      projector.project({ kind: 'session.started', threadId, engine: 'codex', model: 'gpt-5.5', at: 0, resumed: false })
      log.append(
        projector.project({
          kind: 'context.compaction',
          threadId,
          turnId: 'turn',
          id: 'compact',
          at: Date.parse('2026-12-28T10:02:03.000Z'),
        }),
      )
      if (route === 'background') {
        await syncConversation(ref)
        await syncConversation(ref)
        expect(idle.syncedTo).toBe(log.size())
      }
      const back = (await planSwitch({
        manifest,
        sessionsDir: path.dirname(manifest.dir),
        from: { engine: 'codex', nativeId: threadId, settingsDir: activeSegment(manifest).settingsDir, model: null },
        target: { engine: 'claude', model: null },
        driver: { continuation: { sync: holder.sync } },
      }))!
      expect(back.segment.nativeId).toBe(NATIVE)
      const note = 'ChatGPT compacted its context here at 2026-12-28T10:02:03.000Z'
      expect(holder.sync).toHaveBeenCalledOnce()
      if (route === 'fallback') {
        expect(back.segment.pendingContext).toContain(note)
        return
      }
      const session = { settingsDir, cliConversationId: NATIVE } as PtySession
      carryHeldNotices(session, NATIVE)
      const notice = peekModelSwitchNote(session, 'continue')
      expect(notice).not.toBeNull()
      expect(notice?.text).toContain(note)
      expect(notice?.text).toContain('Its summary is not available')
      notice!.accepted()
      expect(peekModelSwitchNote(session, 'again')).toBeNull()
    },
  )

  async function backgroundCodex() {
    const state = await codexRunning()
    const idle = state.manifest.segments[0]!
    idle.engine = 'codex'
    idle.nativeId = 'idle-codex'
    activeSegment(state.manifest).engine = 'antigravity'
    idle.syncedTo = state.log.size()
    // The manifest cache is weak: a timer may reload this fixture from disk after GC.
    saveManifest(state.manifest)
    vi.useFakeTimers()
    return { ...state, idle }
  }

  it.each(['claude', 'codex', 'antigravity'] as const)(
    'syncs the complete original file-backed message into an idle %s session',
    async (engine) => {
      const { ref, manifest, log } = await codexRunning()
      const idle = manifest.segments[0]!
      idle.engine = engine
      idle.syncedTo = log.size()
      const running = activeSegment(manifest)
      running.engine = engine === 'codex' ? 'antigravity' : 'codex'
      saveManifest(manifest)
      const original = 'Review every line.\n' + 'full original text\n'.repeat(3000) + 'FINAL-LINE\n'
      const input = await prepareMessageFile(running.settingsDir, original)
      log.append([line('file-ask', 'user', input) as never, line('file-reply', 'assistant', 'done') as never])
      await syncConversation(ref)
      expect(holder.sync).toHaveBeenCalledOnce()
      const delivered = holder.sync.mock.calls[0]![1] as Array<{
        entry: { uuid: string; message?: { content: unknown } }
      }>
      expect(delivered.find(({ entry }) => entry.uuid === 'file-ask')?.entry.message?.content).toBe(original)
      expect(idle.syncedTo).toBe(log.size())
    },
  )

  it('batches an idle Codex resume for a prompt and its answer without advancing the cursor early', async () => {
    const { ref, log, idle } = await backgroundCodex()
    for (let round = 0; round < 3; round++) {
      await pass(ref, 1)
      collect()
    }
    const before = idle.syncedTo
    log.append([line('ask', 'user', 'question') as never])
    scheduleConversationSync(ref)
    await pass(ref, 10_000)
    expect(holder.sync).not.toHaveBeenCalled()
    expect(idle.syncedTo).toBe(before)
    expect(idle.syncDelivery).toBeFalsy()
    log.append([line('reply', 'assistant', 'answer') as never])
    scheduleConversationSync(ref)
    await pass(ref, 2_000)
    expect(uuids()).toEqual(['ask', 'reply'])
    expect(loadManifest(ref.dir)!.segments[0]!.syncedTo).toBe(log.size())
    await pass(ref, 60_000)
    expect(holder.sync).toHaveBeenCalledOnce()
  })

  it('delivers a deferred question once on a fast switch back, even with a late answer', async () => {
    const { ref, log, manifest, idle } = await backgroundCodex()
    log.append([line('ask', 'user', 'question') as never])
    scheduleConversationSync(ref)
    await pass(ref, 2_000)
    expect(holder.sync).not.toHaveBeenCalled()

    const release = holdConversationSync(ref)
    const running = activeSegment(manifest)
    const continuation = { syncOpen: holder.sync, batchUntilReply: true }
    const back = (await planSwitch({
      manifest,
      sessionsDir: path.dirname(manifest.dir),
      from: { engine: running.engine, nativeId: running.nativeId!, settingsDir: running.settingsDir, model: null },
      target: { engine: 'codex', model: null },
      driver: { continuation },
    }))!
    expect(back.segment.nativeId).toBe(idle.nativeId)
    expect(back.continuation).toEqual({ session: 'resume', delivery: 'native' })
    log.append([line('reply', 'assistant', 'answer') as never])
    await deliverOpened(back, continuation, idle.nativeId)
    expect(uuids()).toEqual(['ask'])
    await deliverSwitchTail(back, continuation, idle.nativeId)
    expect(uuids()).toEqual(['reply'])
    commitSwitch(back)
    await deliverSwitchTail(back, continuation, idle.nativeId, true, true)
    expect(back.segment.syncedTo).toBe(log.size())
    const count = holder.sync.mock.calls.length
    release()
    await pass(ref, 60_000)
    const codexCalls = holder.sync.mock.calls.filter(([target]) => (target as { engine: string }).engine === 'codex')
    expect(codexCalls).toHaveLength(count)
    expect(codexCalls.flatMap(uuids)).toEqual(['ask', 'reply'])
  })

  it('goes past a call the engine was killed in once the chat goes on', async () => {
    const { ref, log, manifest } = await codexRunning()
    const idle = manifest.segments[0]!
    idle.syncedTo = log.size()
    const reply = (uuid: string, content: unknown) => ({
      type: 'assistant',
      uuid,
      parentUuid: null,
      message: { id: `msg-${uuid}`, role: 'assistant', content },
    })
    log.append([
      line('u2', 'user', 'run it') as never,
      reply('cut', [{ type: 'tool_use', id: 't1', name: 'Bash', input: {} }]) as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['u2'])
    log.append([
      line('u3', 'user', 'go on') as never,
      reply('a3', [{ type: 'text', text: 'done' }]) as never,
      line('u4', 'user', 'and more') as never,
      reply('a4', [{ type: 'text', text: 'done again' }]) as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['cut', 'u3', 'a3', 'u4', 'a4'])
    expect(idle.syncedTo).toBe(log.size())
    await syncConversation(ref)
    expect(holder.sync).toHaveBeenCalledTimes(2)
  })

  it('does not delay another engine while waiting for a Codex batch', async () => {
    const { ref, log, idle, manifest } = await backgroundCodex()
    const other = { ...idle, engine: 'claude' as const, nativeId: NATIVE, settingsDir: idle.settingsDir + '-other' }
    manifest.segments.unshift(other)
    manifest.active++
    log.append([line('ask', 'user', 'question') as never])
    scheduleConversationSync(ref)
    await pass(ref, 2_000)
    expect(holder.sync).toHaveBeenCalledOnce()
    expect(holder.sync.mock.calls[0]![0]).toMatchObject({ engine: 'claude' })
    expect(other.syncedTo).toBe(log.size())
    expect(idle.syncedTo).toBeLessThan(log.size())
  })

  it('retries a pending Codex write without waiting for an answer', async () => {
    const { ref, log, idle } = await backgroundCodex()
    log.append([line('ask', 'user', 'question') as never])
    holder.sync.mockRejectedValueOnce(new Error('partial write'))
    await syncConversation(ref)
    expect(idle.syncFallback).toBe('native_sync_failed')
    expect(idle.syncDelivery).toBeTruthy()
    scheduleConversationSync(ref)
    await pass(ref, 2_000)
    expect(holder.sync).toHaveBeenCalledTimes(2)
    expect(uuids()).toEqual(['ask'])
    expect(idle.syncedTo).toBe(log.size())
  })

  it.each([true, false])('flushes a lone prompt on explicit sync or once quiet (explicit=%s)', async (explicit) => {
    const { ref, log } = await backgroundCodex()
    log.append([line('ask', 'user', 'question') as never])
    scheduleConversationSync(ref)
    await pass(ref, 2_000)
    expect(holder.sync).not.toHaveBeenCalled()
    if (explicit) await syncConversation(ref)
    else await pass(ref, 30_000)
    expect(uuids()).toEqual(['ask'])
    expect(loadManifest(ref.dir)!.segments[0]!.syncedTo).toBe(log.size())
    await pass(ref, 60_000)
    expect(holder.sync).toHaveBeenCalledOnce()
  })

  it('counts capacity incrementally and delivers only the delta to an existing compacted native session', async () => {
    const { ref, manifest, log } = await codexRunning()
    const segment = manifest.segments[0]!
    log.append([line('large', 'assistant', 'x'.repeat(200_000)) as never])
    const continuation = { budget: { ...holder.budget, capacity: 100_000 } }
    const source = { conversationId: ref.id, engine: 'codex' as const, model: null, target: 'claude' as const }
    expect(await exceedsContext(log.file, segment, source, continuation)).toBe(false)
    segment.syncedTo = log.size()
    const from = log.size()
    log.append([line('new', 'user', 'y'.repeat(200_000)) as never])
    const reads = countReads(log.file)
    try {
      expect(await exceedsContext(log.file, segment, source, continuation)).toBe(true)
      expect(reads.bytes).toBe(log.size() - from)
      expect(await exceedsContext(log.file, segment, source, continuation)).toBe(true)
      expect(reads.bytes).toBe(log.size() - from)
    } finally {
      reads.restore()
    }
    holder.inputLimit = 400_000
    await syncConversation(ref)
    expect(holder.sync).toHaveBeenCalledOnce()
    expect(uuids()).toEqual(['new'])
    expect(segment.syncedTo).toBe(log.size())
  })
  it('isolates unavailable media and retries a quiet conversation without another user turn', async () => {
    const { ref, manifest, log } = await codexRunning()
    const first = manifest.segments[0]!
    first.syncedTo = log.size()
    const second = {
      ...first,
      engine: 'antigravity' as const,
      nativeId: 'agy-id',
      settingsDir: first.settingsDir + '-agy',
    }
    manifest.segments.splice(manifest.active, 0, second)
    manifest.active++
    log.append([line('pixels', 'user', 'the temporarily unavailable image') as never])
    let unavailable = true
    holder.sync.mockImplementation(async (target) => {
      if ((target as { engine: string }).engine === 'antigravity' && unavailable)
        throw new MediaUnavailable('temporary image read failure')
      return { kind: 'delivered' }
    })
    vi.useFakeTimers()
    scheduleConversationSync(ref, 1)
    await pass(ref, 1)
    expect(first.syncedTo).toBe(log.size())
    expect(second.syncedTo).toBeLessThan(log.size())
    unavailable = false
    await pass(ref, 10_000)
    expect(second.syncedTo).toBe(log.size())
    const calls = holder.sync.mock.calls.length
    await pass(ref, 60_000)
    expect(holder.sync).toHaveBeenCalledTimes(calls)
  })

  it('seeks past known own ranges before reading, retaining foreign late turns between them', async () => {
    const { ref, manifest, log } = await codexRunning()
    const own = manifest.segments[0]!
    own.syncedTo = log.size()
    const from = log.size()
    log.append([line('own-late', 'assistant', 'x'.repeat(200_000)) as never])
    const middle = log.size()
    log.append([line('foreign-late', 'user', 'keep this') as never])
    const end = log.size()
    log.append([line('own-later', 'assistant', 'y'.repeat(200_000)) as never])
    Object.assign(own, {
      ownRanges: [
        { from, to: middle },
        { from: end, to: log.size() },
      ],
    })
    const reads = countReads(log.file)
    try {
      await syncConversation(ref)
      // The first pass also counts what the session holds: the log once, for all later ones.
      expect(reads.bytes).toBe(log.size() + end - middle)
      expect(uuids()).toEqual(['foreign-late'])
      expect(own.syncedTo).toBe(log.size())
    } finally {
      reads.restore()
    }
  })

  it('writes whole turns into the idle session, never the running one, and remembers how far', async () => {
    const { ref, settingsDir, manifest, log } = await codexRunning()
    log.append([
      line('c1', 'user', 'And the colour is teal.') as never,
      {
        type: 'assistant',
        uuid: 'c2',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call_1', name: 'x', input: {} }] },
      } as never,
    ])
    await syncConversation(ref)
    expect(holder.sync).toHaveBeenCalledTimes(1)
    const [target] = holder.sync.mock.calls[0] as [{ engine: string; nativeId: string; settingsDir: string }]
    expect(target).toMatchObject({ engine: 'claude', nativeId: NATIVE, settingsDir })
    expect(uuids()).toEqual(['c1'])

    log.append([
      {
        type: 'user',
        uuid: 'c3',
        message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_1', content: 'ok' }] },
      } as never,
      line('c4', 'assistant', 'Teal.') as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c2', 'c3', 'c4'])
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
    resetManifestCacheForTests()
    expect(loadManifest(ref.dir)!.segments[0]!.syncedTo).toBe(log.size())

    holder.sync.mockClear()
    await syncConversation(ref)
    expect(holder.sync).not.toHaveBeenCalled()
  })

  it('keeps the position and the reason when the driver falls back', async () => {
    const { ref, manifest, log } = await codexRunning()
    holder.sync.mockResolvedValue({ kind: 'fallback', reason: 'native_sync_failed' })
    log.append([line('c1', 'user', 'teal') as never])
    await syncConversation(ref)
    expect(manifest.segments[0]!.syncedTo).toBeUndefined()
    expect(manifest.segments[0]!.syncFallback).toBe('native_sync_failed')
  })

  it('a tool call the switch cut never stops the sync: the marker closes it', async () => {
    const { ref, manifest, log } = await codexRunning()
    log.append([
      line('c1', 'user', 'Read it.') as never,
      {
        type: 'assistant',
        uuid: 'c2',
        message: { role: 'assistant', content: [{ type: 'tool_use', id: 'call_cut', name: 'x', input: {} }] },
      } as never,
    ])
    log.appendSwitchMarker({ engine: 'antigravity', model: null, label: 'Gemini' }, ref.id)
    log.append([line('g1', 'user', 'Gemini now.') as never])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c1', 'c2', 'g1'])
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
  })

  it('never gives a session its own entries back, even those that land after the switch', async () => {
    const { ref, manifest, log } = await codexRunning()
    log.append([
      { ...line('late', 'assistant', 'Claude, late.'), sessionId: NATIVE } as never,
      line('c1', 'user', 'teal') as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c1'])
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
    holder.sync.mockClear()
    log.append([{ ...line('late2', 'assistant', 'Claude, later.'), sessionId: NATIVE } as never])
    await syncConversation(ref)
    expect(holder.sync).not.toHaveBeenCalled()
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
  })

  it('gives every original turn natively even above the target context window', async () => {
    const { ref, log } = await codexRunning()
    const big = 'ж'.repeat(250_000) // ~62k tokens by the CLI estimate
    log.append([
      line('c1', 'user', `OLDEST-FACT ${big} OLDEST-FACT`) as never,
      line('c2', 'assistant', `noted ${big}`) as never,
      line('c3', 'user', 'NEWEST-FACT') as never,
      line('c4', 'assistant', 'ok') as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c1', 'c2', 'c3', 'c4'])
    const context = holder.sync.mock.calls[0]![2] as { earlier?: string }
    expect(context.earlier).toBeUndefined()
  })

  it('replays the committed original range after a partial write, restart and log growth', async () => {
    const { ref, log } = await codexRunning()
    const big = 'x'.repeat(250_000)
    log.append([
      line('first', 'user', `OLDEST ${big}`) as never,
      line('second', 'assistant', big) as never,
      line('third', 'user', 'NEWEST') as never,
    ])
    holder.sync.mockImplementationOnce(async () => ({ kind: 'fallback', reason: 'native_sync_failed' }))
    await syncConversation(ref)
    const original = holder.sync.mock.calls[0]!
    resetManifestCacheForTests()
    log.append([line('grown', 'user', big) as never])
    await syncConversation(ref)
    const ids = (items: unknown) => (items as Array<{ entry: { uuid: string } }>).map((item) => item.entry.uuid)
    expect(ids(holder.sync.mock.calls[1]![1])).toEqual(ids(original[1]))
    const originalContext = original[2] as Record<string, unknown>
    expect(holder.sync.mock.calls[1]![2]).toEqual({ ...originalContext, readAttachment: expect.any(Function) })
    expect(uuids()).toEqual(['grown'])
    expect(holder.sync).toHaveBeenCalledTimes(3)
  })

  it('a switch readies a session for resume only after a write into it ended', async () => {
    const { ref, manifest, log } = await codexRunning()
    log.append([line('c1', 'user', 'teal') as never])
    let release!: () => void
    holder.sync.mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ kind: 'delivered' }))))
    const background = syncConversation(ref)
    await vi.waitFor(() => expect(holder.sync).toHaveBeenCalledTimes(1))
    const order: string[] = []
    const switching = planSwitch({
      manifest,
      sessionsDir: path.dirname(manifest.dir),
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir: manifest.dir, model: null },
      target: { engine: 'claude', model: null },
      driver: {
        prepareSegmentResume: async () => {
          order.push('repair')
          return true
        },
      },
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    order.push('write ends')
    release()
    await background
    await switching
    expect(order).toEqual(['write ends', 'repair'])
  })

  it('waits while a switch runs and while the stopping process still writes', async () => {
    const { ref, settingsDir, log } = await codexRunning()
    log.append([line('c1', 'user', 'teal') as never])
    const release = holdConversationSync(ref)
    await syncConversation(ref)
    expect(holder.sync).not.toHaveBeenCalled()
    release()

    let exited!: () => void
    noteRetiring(settingsDir, new Promise<void>((resolve) => (exited = resolve)))
    const running = syncConversation(ref)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(holder.sync).not.toHaveBeenCalled()
    exited()
    await running
    expect(holder.sync).toHaveBeenCalledTimes(1)
  })
})

it.each(['claude', 'codex', 'antigravity'] as const)(
  'background delivery reaches an idle %s through the registry contract',
  async (engine) => {
    const { ref, manifest, log } = await codexRunning()
    manifest.segments[0]!.engine = engine
    manifest.segments[0]!.nativeId = `idle-${engine}`
    activeSegment(manifest).engine = engine === 'antigravity' ? 'claude' : 'antigravity'
    log.append([line('new-foreign', 'user', 'FALCON') as never])
    await syncConversation(ref)
    expect(holder.sync).toHaveBeenCalledTimes(1)
    expect(holder.sync.mock.calls[0]![0]).toMatchObject({ engine, nativeId: `idle-${engine}` })
    expect(uuids()).toContain('new-foreign')
    await syncConversation(ref)
    expect(holder.sync).toHaveBeenCalledTimes(1)
  },
)
