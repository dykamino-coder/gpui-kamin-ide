import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

/**
 * INC-2026-0070: after the Bridge container was recreated a Chat tab could
 * reconnect as a NEW empty conversation and overwrite its stored id. The
 * client used to drop the stored id on its own after repeated establish
 * timeouts or fast resumed exits, and adopted the server's fresh id after a
 * resume-not-found. These tests drive the actual ConnectionManager message
 * path: the stored id is always re-sent, never replaced without a user choice.
 */

const h = vi.hoisted(() => ({
  warnings: [] as Array<{ message: string; items: string[]; answer: (choice?: string) => void }>,
  identity: [] as Array<Record<string, unknown>>,
}))
vi.mock('vscode', () => ({
  window: {
    showWarningMessage: vi.fn((message: string, ...items: string[]) => new Promise((resolve) => {
      h.warnings.push({ message, items, answer: resolve })
    })),
  },
}))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/incident-diagnostics', async (importOriginal) => {
  const real = await importOriginal<typeof import('@kamin/bridge-host/incident-diagnostics')>()
  return {
    ...real,
    recordConversationIdentity: (tabId: string, fields: unknown) => {
      const record = real.normalizeConversationIdentity(tabId, fields)
      if (record) h.identity.push(record as unknown as Record<string, unknown>)
    },
  }
})

import { ConnectionManager } from './kaminide-tab'
import { conversationRef } from '@kamin/bridge-client/node'
import '@kamin/bridge-client/node'
import { TranscriptMirror } from '@kamin/bridge-client/host/transcript-mirror'
import { configureOwnedNotices } from '@kamin/bridge-host/main/notifications/toast-window'
import { formatIncidentLine, normalizeConversationIdentity } from '@kamin/bridge-host/incident-diagnostics'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'
import { TabHooks } from '@kamin/bridge-client/host/tab-hooks'
const tabHooks = new TabHooks()

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

const managers: ConnectionManager[] = []
const adopted: Array<[string, string | null]> = []
const detached: Array<[string, string]> = []

function manager(stored?: string) {
  const m = new ConnectionManager({ serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: vi.fn() } } as unknown as BrowserWindow, 'tab', stored, undefined, undefined, tabHooks)
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(), on: vi.fn(), close: vi.fn(), terminate: vi.fn(),
  }
  const internal = m as any
  internal.ws = socket
  return { m, internal, frames, socket }
}

async function startSession(internal: any, socket: unknown): Promise<void> {
  await internal.startSession(socket)
}

beforeEach(() => {
  h.warnings.length = 0
  h.identity.length = 0
  adopted.length = 0
  detached.length = 0
  tabHooks.onConversationId = (tab, id) => { adopted.push([tab, id]) }
  tabHooks.onDetachedConversation = (tab, id) => { detached.push([tab, id]) }
})
afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
  tabHooks.onConversationId = null
  tabHooks.onDetachedConversation = null
  vi.useRealTimers()
})

describe('INC-2026-0070 conversation identity across reconnects', () => {
  it.each([true, false])('defers future history and reopens both mirrors (explicit reset: %s)', async (reset) => {
    const cache = await mkdtemp(path.join(tmpdir(), 'bridge-identity-'))
    vi.stubEnv('KAMIN_CACHE_DIR', cache)
    const mirrors: TranscriptMirror[] = []
    try {
      const { m, internal } = manager(A)
      internal.dispatchMessage({ type: 'session:created', sessionId: 'live' })
      internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: A, revision: 1 })
      const a = { uuid: 'a', type: 'user', message: { content: 'A_ONLY' }, _pos: 0, _posEnd: 100 }
      const b = { uuid: 'b', type: 'user', message: { content: 'B_ONLY' }, _pos: 0, _posEnd: 100 }
      const stamp = { sessionId: 'live', conversationId: B, revision: 2 }
      internal.dispatchMessage({ type: 'jsonl:entries', entries: [a], sessionId: 'live', conversationId: A, revision: 1 })
      internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head-a', sessionId: 'live', conversationId: A, revision: 1 })
      const mirrorA = internal.mirror as TranscriptMirror
      mirrors.push(mirrorA)
      if (reset) internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true, ...stamp })
      internal.dispatchMessage({ type: 'jsonl:entries', entries: [b], ...stamp })
      internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', replayComplete: true, fileHead: 'head-b', ...stamp })
      expect(m.getConversationId()).toBe(A)
      expect(internal.cachedJsonlEntries).toEqual([a])
      internal.dispatchMessage({ type: 'session:conversation-id', ...stamp })
      expect(m.getConversationId()).toBe(B)
      expect(internal.cachedJsonlEntries).toEqual([b])
      internal.dispatchMessage({ type: 'jsonl:status', status: 'watching', compacted: true, sessionId: 'live', conversationId: A, revision: 1 })
      internal.dispatchMessage({ type: 'jsonl:entries', entries: [a], sessionId: 'live', conversationId: A, revision: 1 })
      expect(internal.cachedJsonlEntries).toEqual([b])
      mirrors.push(internal.mirror)
      for (const mirror of mirrors) {
        await (mirror as any).queue
        await mirror.close()
      }
      const reopenedA = new TranscriptMirror(path.join(cache, 'transcripts'), A)
      const reopenedB = new TranscriptMirror(path.join(cache, 'transcripts'), B)
      expect(await reopenedA.readTail(10)).toEqual([a])
      expect(await reopenedB.readTail(10)).toEqual([b])
      expect(await reopenedA.readCursor()).toMatchObject({ head: 'head-a', lastUuid: 'a' })
      expect(await reopenedB.readCursor()).toMatchObject({ head: 'head-b', lastUuid: 'b' })
    } finally {
      for (const m of managers.splice(0)) m.disconnect({ endSession: true })
      for (const mirror of mirrors) {
        await (mirror as any).queue
        await mirror.close()
      }
      vi.unstubAllEnvs()
      await rm(cache, { recursive: true, force: true })
    }
  })

  it('acknowledges the adopted identity version and ignores delayed older announcements', () => {
    const { m, internal, frames } = manager(A)
    internal.dispatchMessage({ type: 'session:created', sessionId: 'live' })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: B, revision: 2 })
    expect(m.getConversationId()).toBe(B)
    expect(frames).toContainEqual({ type: 'session:conversation-id-ack', sessionId: 'live', conversationId: B, revision: 2 })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: A, revision: 1 })
    expect(m.getConversationId()).toBe(B)
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'other', conversationId: A, revision: 3 })
    expect(m.getConversationId()).toBe(B)
  })

  it('a repeated announcement is acknowledged again and changes nothing; a late old identity never moves the tab', () => {
    const { m, internal, frames } = manager(A)
    internal.dispatchMessage({ type: 'session:created', sessionId: 'live' })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: B, revision: 2 })
    const cache = internal.cachedJsonlEntries
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: B, revision: 2 })
    expect(adopted).toEqual([['tab', B]])
    expect(internal.cachedJsonlEntries).toBe(cache)
    expect(frames.filter((f) => f.type === 'session:conversation-id-ack')).toHaveLength(2)
    // An engine switch that publishes the old conversation while preparing the target.
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'live', conversationId: A, revision: 2 })
    expect(m.getConversationId()).toBe(B)
    expect(adopted).toEqual([['tab', B]])
    expect(frames.filter((f) => f.type === 'session:conversation-id-ack')).toHaveLength(2)
  })

  it('repeated establish timeouts keep resuming the stored id and only offer a new conversation', async () => {
    vi.useFakeTimers()
    const { m, internal, frames, socket } = manager(A)
    for (let attempt = 0; attempt < 4; attempt++) {
      internal.state = { status: 'connected' }
      internal.ws = socket
      await startSession(internal, socket)
      vi.advanceTimersByTime(25_000)
    }
    expect(m.getConversationId()).toBe(A)
    expect(frames.map((f) => f.type)).toEqual(['session:resume', 'session:resume', 'session:resume', 'session:resume'])
    expect(frames.every((f) => f.conversationId === A)).toBe(true)
    expect(h.warnings).toHaveLength(1)
    expect(h.warnings[0]!.items).toEqual(['Start new conversation'])
    expect(h.identity.filter((r) => r.action === 'establish-timeout').map((r) => r.count)).toEqual([1, 2, 3, 4])
  })

  it('only an explicit user choice switches an unreachable tab to session:create', async () => {
    vi.useFakeTimers()
    const { m, internal, frames, socket } = manager(A)
    for (let attempt = 0; attempt < 3; attempt++) {
      internal.state = { status: 'connected' }
      await startSession(internal, socket)
      vi.advanceTimersByTime(25_000)
    }
    h.warnings[0]!.answer('Start new conversation')
    await vi.advanceTimersByTimeAsync(0)
    expect(m.getConversationId()).toBe(A)
    expect(h.identity.some((r) => r.action === 'user-new')).toBe(true)
    frames.length = 0
    internal.ws = socket
    await startSession(internal, socket)
    expect(frames[0]).toMatchObject({ type: 'session:create' })
  })

  it('fast resumed exits park reconnect with the stored id instead of starting fresh', async () => {
    const { m, internal, socket } = manager(A)
    for (let i = 0; i < 3; i++) {
      internal.ws = socket
      internal.dispatchMessage({ type: 'session:created', sessionId: `s${i}` })
      internal.dispatchMessage({ type: 'session:exit', code: 1, sessionId: `s${i}` })
    }
    expect(m.getConversationId()).toBe(A)
    expect(internal.identity.parked).toBe(true)
    expect(m.getState().status).toBe('error')
    expect(h.warnings).toHaveLength(1)
    expect(h.warnings[0]!.items).toEqual(['Start new conversation', 'Retry'])
    const scheduled = internal.link.reconnectTimer
    h.warnings[0]!.answer('Retry')
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(internal.identity.parked).toBe(false)
    expect(m.getConversationId()).toBe(A)
    expect(scheduled).toBeNull()
    expect(socket.terminate).toHaveBeenCalled()
  })

  it('the resume notice belongs to the tab episode and closes when the resume succeeds', () => {
    const host = { show: vi.fn(() => new Promise<string | undefined>(() => {})), close: vi.fn() }
    configureOwnedNotices(host)
    try {
      const { internal, socket } = manager(A)
      for (let i = 0; i < 3; i++) {
        internal.ws = socket
        internal.dispatchMessage({ type: 'session:created', sessionId: `s${i}` })
        internal.dispatchMessage({ type: 'session:exit', code: 1, sessionId: `s${i}` })
      }
      expect(host.show).toHaveBeenCalledOnce()
      expect(host.show.mock.calls[0]).toEqual([
        expect.stringContaining('Resuming this conversation keeps failing'),
        { severity: 'warning', owner: 'tab/tab/resume' },
        'Start new conversation', 'Retry',
      ])
      expect(h.warnings).toHaveLength(0)
      host.close.mockClear()
      internal.ws = socket
      internal.dispatchMessage({ type: 'session:created', sessionId: 'resumed' })
      expect(host.close).toHaveBeenCalledWith('tab/tab/resume')
    } finally {
      configureOwnedNotices(null)
    }
  })

  it('a choice made in the tab closes the resume notice', () => {
    const host = { show: vi.fn(() => new Promise<string | undefined>(() => {})), close: vi.fn() }
    configureOwnedNotices(host)
    try {
      const { m } = manager(A)
      m.retryStoredConversation()
      m.chooseNewConversation()
      expect(host.close.mock.calls).toEqual([['tab/tab/resume'], ['tab/tab/resume']])
    } finally {
      configureOwnedNotices(null)
    }
  })

  it('not-found without a session preserves identity and blocks input and output until a choice', async () => {
    const { m, internal, frames, socket } = manager(A)
    await startSession(internal, socket)
    expect(frames[0]).toMatchObject({ type: 'session:resume', conversationId: A, noSpawnOnNotFound: true })
    internal.dispatchMessage({ type: 'session:resume-not-found' })
    expect(m.getState()).toMatchObject({ status: 'error', resumeNotFound: true })
    expect(m.getState().sessionId).toBeUndefined()
    expect(internal.link.establishTimer).toBeNull()
    expect(internal.identity.parked).toBe(true)
    expect(m.getConversationId()).toBe(A)
    frames.length = 0
    m.sendInput('blocked')
    internal.dispatchMessage({ type: 'session:output', data: 'temporary' })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 's', conversationId: B })
    expect(frames).toEqual([])
    expect(adopted).toEqual([])
    expect(internal.window.webContents.send.mock.calls.some(([channel]: string[]) => channel === 'pty-output')).toBe(false)
    m.retryStoredConversation()
    expect(m.getConversationId()).toBe(A)
    expect(socket.terminate).toHaveBeenCalled()
    await startSession(internal, socket)
    expect(frames[0]).toMatchObject({ type: 'session:resume', conversationId: A })
  })

  it('old-server fallback ends its temporary CLI and explicit new sends create before unbinding', async () => {
    const { m, internal, frames } = manager(A)
    internal.dispatchMessage({ type: 'session:created', sessionId: 'temporary', resumeNotFound: true })
    expect(frames).toEqual([{ type: 'session:end' }])
    expect(m.getState().sessionId).toBeUndefined()
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'temporary', conversationId: B })
    internal.dispatchMessage({ type: 'session:exit', sessionId: 'temporary', code: 0 })
    expect(m.getConversationId()).toBe(A)
    expect(internal.link.reconnectTimer).toBeNull()
    m.chooseNewConversation()
    await Promise.resolve()
    expect(frames.at(-1)).toMatchObject({ type: 'session:create' })
    expect(m.getConversationId()).toBe(A)
    expect(m.isIdentityHeld()).toBe(true)
    internal.dispatchMessage({ type: 'session:created', sessionId: 'chosen' })
    expect(m.getConversationId()).toBeNull()
    expect(m.isIdentityHeld()).toBe(false)
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'chosen', conversationId: B })
    expect(m.getConversationId()).toBe(B)
    expect(adopted).toEqual([['tab', null], ['tab', B]])
  })

  it('failed explicit create preserves the saved identity and can be retried as resume', async () => {
    const { m, internal, frames, socket } = manager(A)
    internal.dispatchMessage({ type: 'session:resume-not-found' })
    m.chooseNewConversation()
    await Promise.resolve()
    expect(frames.at(-1)).toMatchObject({ type: 'session:create' })
    internal.dispatchMessage({ type: 'session:error', error: 'Synthetic creation failure' })
    expect(m.getConversationId()).toBe(A)
    expect(adopted).toEqual([])
    expect(m.getState().resumeNotFound).toBe(true)
    m.retryStoredConversation()
    internal.ws = socket
    await startSession(internal, socket)
    expect(frames.at(-1)).toMatchObject({ type: 'session:resume', conversationId: A })
  })

  it('a successful resume ends a hold; first discovery and compact-chain changes are adopted and logged', () => {
    const held = manager(A)
    held.internal.dispatchMessage({ type: 'session:created', sessionId: 's', resumeNotFound: true })
    held.internal.dispatchMessage({ type: 'session:created', sessionId: 's2' })
    expect(held.m.isIdentityHeld()).toBe(false)

    const { m, internal } = manager()
    internal.dispatchMessage({ type: 'session:created', sessionId: 'n' })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'n', conversationId: A })
    internal.dispatchMessage({ type: 'session:conversation-id', sessionId: 'n', conversationId: B })
    expect(m.getConversationId()).toBe(B)
    expect(adopted).toEqual([['tab', A], ['tab', B]])
    const adopts = h.identity.filter((r) => r.action === 'adopt')
    expect(adopts.map((r) => r.reason)).toEqual(['discovered', 'changed'])
    expect(adopts[1]).toMatchObject({ storedRef: conversationRef(A), nextRef: conversationRef(B) })
  })

  it('identity records are allowlisted pseudonyms matching the server journal refs', () => {
    // Same fixed vector as server/src/core/logging/lifecycle.test.ts.
    expect(conversationRef(A)).toBe('53d31033b678')
    const record = normalizeConversationIdentity('tab-secret', {
      action: 'hold', stored: A, next: B, reason: 'not-found', count: 2.7, payload: 'private',
    })!
    const line = formatIncidentLine(record)
    expect(record).toMatchObject({ action: 'hold', storedRef: '53d31033b678', nextRef: 'a09e04d7ed68', count: 2 })
    expect(line).not.toContain(A)
    expect(line).not.toContain(B)
    expect(line).not.toContain('tab-secret')
    expect(line).not.toContain('private')
    expect(normalizeConversationIdentity('t', { action: 'drop-everything' })).toBeNull()
  })
})
