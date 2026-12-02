// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { deleteConversation } from './useSavedSessions'
import { toasts } from '../signals/toasts'

afterEach(() => {
  toasts.value = []
})

const bridgeWith = (result: unknown) => ({
  deleteSessionData: vi.fn(async () => result),
  removeSavedSession: vi.fn(async () => {}),
  getConfig: vi.fn(async () => ({})),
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
    expect(reload).not.toHaveBeenCalled()
    expect(toasts.value).toEqual([])
  })
})
