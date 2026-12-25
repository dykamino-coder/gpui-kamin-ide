import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SIGN_IN_ANSWER_MS, watchSignInLinks } from './antigravity-sign-in-check'

const agy = vi.hoisted(() => ({ answer: null as unknown as (text: string) => void }))
vi.mock('./antigravity-catalog', () => ({
  runAntigravityCommand: () => new Promise<string>((resolve) => (agy.answer = resolve)),
}))
vi.mock('./antigravity-home', () => ({
  ANTIGRAVITY_SIGN_IN_REQUIRED: 'sign in',
  antigravityAccount: () => ({ loggedIn: true }),
  observeAntigravitySignIn: () => {},
}))

const LINK = 'see https://accounts.google.com/o/oauth2/auth?state=1 '
const watch = () => {
  const chat = { hold: vi.fn(), refuse: vi.fn() }
  return { ...chat, read: watchSignInLinks(chat) }
}
beforeEach(() => vi.useFakeTimers())
// The question is shared by all chats: answer the one still open.
afterEach(async () => {
  agy.answer('')
  await vi.advanceTimersByTimeAsync(0)
  expect(vi.getTimerCount()).toBe(0)
  vi.useRealTimers()
})

it('holds the console until agy says that it is signed in', async () => {
  const chat = watch()
  chat.read(LINK)
  expect(chat.hold.mock.calls).toEqual([[true]])
  agy.answer('Signed in as someone')
  await vi.advanceTimersByTimeAsync(0)
  expect(chat.hold.mock.calls).toEqual([[true], [false]])
  expect(chat.refuse).not.toHaveBeenCalled()
})

it('does not hold the console for good when agy never answers', async () => {
  const chat = watch()
  chat.read(LINK)
  await vi.advanceTimersByTimeAsync(SIGN_IN_ANSWER_MS - 1)
  expect(chat.refuse).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(chat.refuse.mock.calls).toEqual([['unverified']])
})
