import { describe, expect, it } from 'vitest'
import {
  assertConversationAvailable,
  ConversationAlreadyOwnedError,
  withConversationOwner,
} from './session-conversation-owner'
import type { PtySession } from '../types/pty'

describe('conversation claims', () => {
  it('releases failed claims and aborts a waiter without releasing its owner', async () => {
    let finish!: () => void
    const owner = withConversationOwner(
      () => [],
      't',
      ['id'],
      undefined,
      undefined,
      () =>
        new Promise<void>((r) => {
          finish = r
        }),
    )
    const cancel = new AbortController()
    const waiter = withConversationOwner(
      () => [],
      't',
      ['id'],
      undefined,
      cancel.signal,
      async () => {
        throw new Error('must not launch')
      },
    )
    cancel.abort(new Error('disconnected'))
    await expect(waiter).rejects.toThrow('disconnected')
    let launched = false
    const next = withConversationOwner(
      () => [],
      't',
      ['id'],
      undefined,
      undefined,
      async () => {
        launched = true
      },
    )
    await Promise.resolve()
    expect(launched).toBe(false)
    finish()
    await Promise.all([owner, next])
    await expect(
      withConversationOwner(
        () => [],
        't',
        ['id'],
        undefined,
        undefined,
        async () => {
          throw new Error('failed')
        },
      ),
    ).rejects.toThrow('failed')
    await expect(
      withConversationOwner(
        () => [],
        't',
        ['id'],
        undefined,
        undefined,
        async () => 1,
      ),
    ).resolves.toBe(1)
  })
  it('isolates token namespaces and permits only the exact predecessor during a switch', () => {
    const live = { id: 'a', tokenId: 't', state: 'running', conversation: { id: 'id' } } as PtySession
    expect(() => assertConversationAvailable([live], 't', ['id'])).toThrow(ConversationAlreadyOwnedError)
    expect(() => assertConversationAvailable([live], 'other', ['id'])).not.toThrow()
    expect(() => assertConversationAvailable([live], 't', ['id'], live)).not.toThrow()
    expect(() => assertConversationAvailable([live], 't', ['id'], { ...live })).toThrow(ConversationAlreadyOwnedError)
  })
})
