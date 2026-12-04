import 'reflect-metadata'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { claudeDriver } from './claude-launch'
import { antigravityDriver } from './antigravity-launch'
import { acknowledgeConversationIdentity, declareConversationIdentity } from './session-conversation-identity'
import type { PtySession } from './types'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send: (value: unknown) => void }, value: unknown) => ws.send(value),
}))

describe('versioned conversation declaration', () => {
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
