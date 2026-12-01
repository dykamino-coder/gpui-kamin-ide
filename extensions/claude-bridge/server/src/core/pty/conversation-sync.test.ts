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
  // The driver's own budget: 100k tokens, one per 4 characters of text.
  budget: {
    tokens: 100_000,
    estimate: (content: unknown) =>
      Math.round((typeof content === 'string' ? content : JSON.stringify(content ?? '')).length / 4),
  },
}))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
vi.mock('./engine-drivers', () => ({
  engineDriver: (engine: string) =>
    engine === 'claude' ? { continuation: { sync: holder.sync, budget: holder.budget } } : {},
}))

import { commitSwitch, planSwitch, slugDirOf, unifiedLogPath } from '../conversation/conversation'
import { activeSegment, loadManifest, resetManifestCacheForTests } from '../conversation/manifest'
import { UnifiedLog } from '../conversation/unified-log'
import {
  holdConversationSync,
  noteRetiring,
  resetConversationSyncForTests,
  syncConversation,
} from './conversation-sync'

const NATIVE = '11111111-2222-4333-8444-555555555555'
let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-sync-'))
  holder.dataDir = path.join(home, 'data')
  holder.sync.mockReset()
  holder.sync.mockResolvedValue({ kind: 'delivered' })
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})

afterEach(() => {
  resetConversationSyncForTests()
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

  it('gives the newest turns within the budget natively and the older ones as a digest', async () => {
    const { ref, log } = await codexRunning()
    const big = 'ж'.repeat(250_000) // ~62k tokens by the CLI estimate
    log.append([
      line('c1', 'user', `OLDEST-FACT ${big} OLDEST-FACT`) as never,
      line('c2', 'assistant', `noted ${big}`) as never,
      line('c3', 'user', 'NEWEST-FACT') as never,
      line('c4', 'assistant', 'ok') as never,
    ])
    await syncConversation(ref)
    expect(uuids()).toEqual(['c2', 'c3', 'c4'])
    const context = holder.sync.mock.calls[0]![2] as { earlier?: string }
    expect(context.earlier).toContain('OLDEST-FACT')
    expect(context.earlier).toContain('too long to be given in full')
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
