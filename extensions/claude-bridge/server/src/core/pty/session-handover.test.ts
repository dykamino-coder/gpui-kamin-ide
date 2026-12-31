import { afterEach, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import {
  ConversationAlreadyOwnedError,
  handedOverAliases,
  pendingHandover,
  withConversationHandover,
  withConversationOwner,
} from './session-conversation-owner'
import { countUserSessions, findSessionByConversation, sessions } from './session-registry'
import { SessionAdmission } from './session-admission'

const session = (id: string) =>
  ({
    id,
    tokenId: 'a',
    state: 'running',
    cliConversationId: 'native',
    conversationAliases: ['prior'],
    registeredTools: [],
  }) as unknown as PtySession

afterEach(() => sessions.clear())

it.each(['switch', 'restart'])('keeps ownership through a %s without charging a dead writer', async (mode) => {
  const old = session('leaving')
  sessions.set(old.id, old)
  const incoming = session('next')
  incoming.cliConversationId = 'new'
  const config = mode === 'switch' ? { replaces: old } : { carryRegistrations: old }
  const open = vi.fn()
  const claim = (name: string, token = 'a') =>
    withConversationOwner(() => sessions.values(), token, [name], {}, undefined, open)
  const resume: Promise<unknown>[] = []
  await withConversationHandover(old, async () => {
    old.conversation = { id: 'shared', dir: '/chat' }
    expect(findSessionByConversation('a', 'native')).toBeUndefined()
    old.state = 'exited'
    // Nine other live chats. Only this conversation is held.
    for (let i = 0; i < 9; i++)
      sessions.set(String(i), { ...session(String(i)), cliConversationId: String(i), conversationAliases: [] })
    const admission = new SessionAdmission(() => sessions.size, countUserSessions, 200)
    admission.reserve('a')()
    sessions.delete(old.id)
    for (const name of ['native', 'prior', 'shared']) resume.push(claim(name))
    await claim('unrelated')
    await claim('native', 'b')
    expect(open).toHaveBeenCalledTimes(2)
    expect(pendingHandover('a', ['shared'], { replaces: { ...old } })).toBeDefined()
    await withConversationOwner(
      () => sessions.values(),
      'a',
      ['shared'],
      config,
      undefined,
      async () => {
        incoming.conversationAliases = handedOverAliases('a', config)
        sessions.set(incoming.id, incoming)
      },
    )
    expect(findSessionByConversation('a', 'shared')).toBeUndefined()
    expect(open).toHaveBeenCalledTimes(2)
  })
  for (const waiting of resume) await expect(waiting).rejects.toMatchObject({ session: incoming })
  expect(findSessionByConversation('a', 'prior')).toBe(incoming)
  expect(open).toHaveBeenCalledTimes(2)
})

it('aborting one waiter does not release a handover and failed handovers unlock', async () => {
  const old = session('old')
  const controller = new AbortController()
  const open = vi.fn()
  const claim = (signal?: AbortSignal) =>
    withConversationOwner(() => sessions.values(), 'a', ['prior'], {}, signal, open)
  await expect(
    withConversationHandover(old, async () => {
      const waiting = claim(controller.signal)
      controller.abort(new Error('cancelled'))
      await expect(waiting).rejects.toThrow('cancelled')
      expect(open).not.toHaveBeenCalled()
      expect(pendingHandover('a', ['native'])).toBeDefined()
      await expect(withConversationHandover({ ...old }, async () => {})).rejects.toThrow('already changing')
      throw new Error('rollback')
    }),
  ).rejects.toThrow('rollback')
  sessions.set(old.id, old)
  await expect(claim()).rejects.toBeInstanceOf(ConversationAlreadyOwnedError)
  sessions.clear()
  await claim()
  expect(open).toHaveBeenCalledOnce()
})
