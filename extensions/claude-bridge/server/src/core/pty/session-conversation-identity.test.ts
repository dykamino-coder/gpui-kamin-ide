import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeDriver } from './claude-driver'
import { antigravityDriver } from './antigravity-driver'
import { acknowledgeConversationIdentity, declareConversationIdentity } from './session-conversation-identity'
import type { PtySession } from '../types/pty'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { registerSubmission, publishSubmission } from './submission-receipts'
import { submittedAttachments } from '../conversation/submission-attachments'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (value: unknown) => void }, value: unknown) => ws.send(value),
}))

describe('versioned conversation declaration', () => {
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'retains structural uploads before and after %s declares its native id',
    (engine) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-submission-native-'))
      const cwd = vi.spyOn(process, 'cwd').mockReturnValue(dir)
      try {
        const session = {
          id: 'live',
          engine,
          ws: { send: vi.fn() },
          conversation: { id: 'shared' },
        } as unknown as PtySession
        // The composer draft production sends with each submission.
        const context = {
          original: { text: 'look', attachments: [{ path: '/workspace/image.png', name: 'image.png', ext: 'png' }] },
        }
        const read = (id: string) =>
          publishSubmission(session, {
            type: 'session:submission',
            sessionId: session.id,
            state: 'read',
            id,
            uuid: 'row-' + id,
            text: 'same',
            createdAt: 1,
            cancelable: false,
          })
        declareConversationIdentity(session, 'shared')
        registerSubmission(session, 'first', 'same', context)
        read('first')
        declareConversationIdentity(session, 'native')
        declareConversationIdentity(session, 'shared')
        registerSubmission(session, 'second', 'same', context)
        expect(submittedAttachments(engine, 'native', 'row-second')).toEqual([])
        read('second')
        registerSubmission(session, 'third', 'same')
        read('third')
        expect(submittedAttachments(engine, 'native', 'row-third')).toEqual([])
        for (const uuid of ['row-first', 'row-second']) {
          expect(submittedAttachments(engine, 'native', uuid)).toEqual(context.original.attachments)
          expect(submittedAttachments(engine, 'shared', uuid)).toEqual([])
        }
      } finally {
        cwd.mockRestore()
        fs.rmSync(dir, { recursive: true, force: true })
      }
    },
  )

  afterEach(() => vi.useRealTimers())

  it.each([claudeDriver, antigravityDriver])(
    'reopens $id by its native identity through repeated shared declarations',
    (driver) => {
      const send = vi.fn()
      const session = { id: 'live', ws: { send }, conversation: { id: 'shared' } } as unknown as PtySession
      for (const id of ['native-one', 'native-two', 'native-three']) {
        declareConversationIdentity(session, id)
        expect(session.cliConversationId).toBe('shared')
        expect(driver.openedNativeId!(session)).toBe(id)
        expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'shared' }))
      }
    },
  )

  it.each([claudeDriver, antigravityDriver])(
    "$id keeps its native identity when the unified log's watcher declares the shared id",
    (driver) => {
      // After an engine switch the driver names its journal (agy: --conversation)
      // and the watcher of the chat's unified log then names the chat.
      const session = { id: 'live', ws: { send: vi.fn() }, conversation: { id: 'shared' } } as unknown as PtySession
      declareConversationIdentity(session, 'native', undefined, false)
      declareConversationIdentity(session, 'shared')
      expect(driver.openedNativeId!(session)).toBe('native')
      expect(session.cliConversationId).toBe('shared')
    },
  )

  it('retains the canonical shared history across native segment changes', () => {
    const send = vi.fn()
    const link = vi.fn()
    const session = { id: 'live', ws: { send }, conversation: { id: 'shared' } } as unknown as PtySession
    declareConversationIdentity(session, 'native-one', link)
    declareConversationIdentity(session, 'native-two', link)
    expect(session.cliConversationId).toBe('shared')
    expect(link).not.toHaveBeenCalled()
    expect(send).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'shared', revision: 1 }))
  })

  it('retries a lost declaration on the same socket until its exact revision is acknowledged', () => {
    vi.useFakeTimers()
    const send = vi.fn()
    const session = { id: 'live', state: 'running', ws: { send, readyState: 1 } } as unknown as PtySession
    declareConversationIdentity(session, 'before')
    declareConversationIdentity(session, 'after')
    expect(acknowledgeConversationIdentity(session, 'before', 1)).toBe(false)
    send.mockClear()
    vi.advanceTimersByTime(3000)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'after', revision: 2 }))
    expect(send.mock.calls.every(([value]) => value.conversationId === 'after')).toBe(true)
    expect(acknowledgeConversationIdentity(session, 'after', 2)).toBe(true)
    send.mockClear()
    vi.advanceTimersByTime(3000)
    expect(send).not.toHaveBeenCalled()
  })

  it('a session replaced on its socket stops announcing its retired identity there', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn()
      const ws = { send, readyState: 1 }
      // An engine switch retires the session with its exit handler suppressed:
      // its state stays 'running' while the replacement uses the same socket.
      const retired = { id: 'retired', state: 'running', ws } as unknown as PtySession
      declareConversationIdentity(retired, 'retired-chat')
      vi.advanceTimersByTime(1500)
      expect(send).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'retired-chat' }))
      const live = { id: 'live', state: 'running', ws } as unknown as PtySession
      declareConversationIdentity(live, 'live-chat')
      send.mockClear()
      vi.advanceTimersByTime(5000)
      expect(send).toHaveBeenCalled()
      expect(send.mock.calls.every(([value]) => value.conversationId === 'live-chat')).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes the current identity, preserves aliases and only accepts its exact acknowledgement', () => {
    const send = vi.fn()
    const link = vi.fn()
    const session = { id: 'live', ws: { send } } as unknown as PtySession
    declareConversationIdentity(session, 'before', link)
    expect(acknowledgeConversationIdentity(session, 'before', 1)).toBe(true)
    declareConversationIdentity(session, 'after', link)
    expect(session.cliConversationId).toBe('after')
    expect(session.conversationAliases).toEqual(['before'])
    expect(link).toHaveBeenCalledExactlyOnceWith('before', 'after')
    expect(acknowledgeConversationIdentity(session, 'before', 1)).toBe(false)
    expect(acknowledgeConversationIdentity(session, 'after', 1)).toBe(false)
    expect(acknowledgeConversationIdentity(session, 'after', 2)).toBe(true)
    declareConversationIdentity(session, 'after', link)
    expect(send).toHaveBeenLastCalledWith({
      type: 'session:conversation-id',
      sessionId: 'live',
      conversationId: 'after',
      revision: 2,
      continues: 'before',
    })
    expect(link).toHaveBeenCalledTimes(1)
  })

  it('keeps a cleared conversation independently resumable instead of linking it to the new one', () => {
    const link = vi.fn()
    const session = { id: 'live', ws: { send: vi.fn() } } as unknown as PtySession
    declareConversationIdentity(session, 'before', link)
    declareConversationIdentity(session, 'after', link, false)
    expect(session.cliConversationId).toBe('after')
    expect(session.conversationAliases ?? []).not.toContain('before')
    expect(link).not.toHaveBeenCalled()
    expect(acknowledgeConversationIdentity(session, 'after', 2)).toBe(true)
  })
})
