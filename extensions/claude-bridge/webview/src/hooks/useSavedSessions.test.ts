// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteConversation } from './useSavedSessions'
import { toasts } from '../signals/toasts'

afterEach(() => {
  toasts.value = []
})

const bridgeWith = (result: { ok: boolean; error?: string } | undefined) => ({
  deleteSessionData: vi.fn(async () => result),
  removeSavedSession: vi.fn(async () => {}),
  serverFetch: vi.fn(async () => ({ ok: true, status: 200, data: null })),
})

describe('deleting a conversation', () => {
  it('keeps the conversation and tells the user when the server could not delete it', async () => {
    const bridge = bridgeWith({ ok: false, error: 'Antigravity could not delete this conversation from its home; try again.' })
    const reload = vi.fn(async () => {})
    expect(await deleteConversation(bridge, 'conv', reload)).toBe(false)
    expect(bridge.removeSavedSession).not.toHaveBeenCalled()
    expect(reload).toHaveBeenCalled()
    expect(toasts.value).toEqual([
      expect.objectContaining({
        type: 'error',
        title: 'Conversation not deleted',
        message: 'Antigravity could not delete this conversation from its home; try again.',
      }),
    ])
  })

  it('drops the saved entry once the server confirms', async () => {
    const bridge = bridgeWith({ ok: true })
    const reload = vi.fn(async () => {})
    expect(await deleteConversation(bridge, 'conv', reload)).toBe(true)
    expect(bridge.removeSavedSession).toHaveBeenCalledWith('conv')
    // The server's statistics go with the host's deletion, not a request of the view.
    expect(bridge.serverFetch).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
    expect(toasts.value).toEqual([])
  })
})
