// Same polyfill the entry point loads (the archive module pulls in the proxy).
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Background sync of a multi-engine conversation: the other engines' idle
// native sessions get whole turns through their driver, never the running
// one, never while a switch runs or a stopping process still writes.

const holder = vi.hoisted(() => ({
  dataDir: '',
  sync: vi.fn<(...args: unknown[]) => Promise<{ kind: 'delivered' } | { kind: 'fallback'; reason: string }>>(),
  inputLimit: null as number | null,
  // The driver's own budget: 100k tokens, one per 4 characters of text.
  budget: {
    tokens: 100_000,
    estimate: (content: unknown) =>
      Math.round((typeof content === 'string' ? content : JSON.stringify(content ?? '')).length / 4),
  },
}))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('./engine-drivers', () => ({
  engineDriver: () => ({
    continuation: { sync: holder.sync, budget: holder.budget },
    nativeCapacity: async () => ({
      windowTokens: null,
      reserveTokens: 20_000,
      requestInputLimitTokens: holder.inputLimit,
    }),
  }),
}))

import { commitSwitch, exceedsContext, planSwitch, slugDirOf, unifiedLogPath } from '../conversation/conversation'
import { activeSegment, loadManifest, resetManifestCacheForTests } from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import { MediaUnavailable } from '../conversation/media'
import {
  holdConversationSync,
  noteRetiring,
  resetConversationSyncForTests,
  scheduleConversationSync,
  syncConversation,
} from './conversation-sync'

const NATIVE = '11111111-2222-4333-8444-555555555555'
let home = ''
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

/** Claude A ran the chat; ChatGPT runs it now. */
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
  activeSegment(manifest).nativeId = 'thread-1'
  return { ref: plan.ref, settingsDir, manifest, log: UnifiedLog.of(unifiedLogPath(plan.ref)) }
}

const uuids = () =>
  (holder.sync.mock.calls.at(-1)![1] as Array<{ entry: { uuid: string; type: string } }>)
    .filter((i) => i.entry.type !== 'system') // the switch marker
    .map((i) => i.entry.uuid)

describe('background sync of the other engines', () => {
  it('counts capacity incrementally and delivers only the delta to an existing compacted native session', async () => {
    const { ref, manifest, log } = await codexRunning()
    const segment = manifest.segments[0]!
    log.append([line('large', 'assistant', 'x'.repeat(200_000)) as never])
    const continuation = { budget: { ...holder.budget, capacity: 100_000 } }
    const source = { conversationId: ref.id, engine: 'codex' as const, model: null, target: 'claude' as const }
    expect(exceedsContext(log.file, segment, source, continuation)).toBe(false)
    segment.syncedTo = log.size()
    const from = log.size()
    log.append([line('new', 'user', 'y'.repeat(200_000)) as never])
    const opened = new Set<number>()
    const open = fs.openSync.bind(fs),
      read = fs.readSync.bind(fs)
    let bytes = 0
    const openSpy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = open(...args)
      if (String(args[0]) === log.file) opened.add(fd)
      return fd
    })
    const readSpy = vi.spyOn(fs, 'readSync').mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
      const n = read(...args)
      if (opened.has(args[0])) bytes += n
      return n
    }) as typeof fs.readSync)
    try {
      expect(exceedsContext(log.file, segment, source, continuation)).toBe(true)
      expect(bytes).toBe(log.size() - from)
      expect(exceedsContext(log.file, segment, source, continuation)).toBe(true)
      expect(bytes).toBe(log.size() - from)
    } finally {
      openSpy.mockRestore()
      readSpy.mockRestore()
    }
    holder.inputLimit = 120_000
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
    await vi.advanceTimersByTimeAsync(1)
    expect(first.syncedTo).toBe(log.size())
    expect(second.syncedTo).toBeLessThan(log.size())
    unavailable = false
    await vi.advanceTimersByTimeAsync(10_000)
    expect(second.syncedTo).toBe(log.size())
    const calls = holder.sync.mock.calls.length
    await vi.advanceTimersByTimeAsync(60_000)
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
    const opened = new Set<number>()
    const open = fs.openSync.bind(fs)
    const read = fs.readSync.bind(fs)
    let bytes = 0
    const openSpy = vi.spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
      const fd = open(...args)
      if (String(args[0]) === log.file) opened.add(fd)
      return fd
    })
    const readSpy = vi.spyOn(fs, 'readSync').mockImplementation(((...args: Parameters<typeof fs.readSync>) => {
      const n = read(...args)
      if (opened.has(args[0])) bytes += n
      return n
    }) as typeof fs.readSync)
    try {
      await syncConversation(ref)
      expect(bytes).toBe(end - middle)
      expect(uuids()).toEqual(['foreign-late'])
      expect(own.syncedTo).toBe(log.size())
    } finally {
      openSpy.mockRestore()
      readSpy.mockRestore()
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
    // The tool call waits for its result: only the user's message is whole.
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

    // Nothing new: no call.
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
    // Claude was left mid-answer: its last entry reached the log after the marker.
    log.append([
      { ...line('late', 'assistant', 'Claude, late.'), sessionId: NATIVE } as never,
      line('c1', 'user', 'teal') as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c1'])
    expect(manifest.segments[0]!.syncedTo).toBe(log.size())
    // Only its own entries since: the position moves on with no write.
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
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(holder.sync).toHaveBeenCalledTimes(1)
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
