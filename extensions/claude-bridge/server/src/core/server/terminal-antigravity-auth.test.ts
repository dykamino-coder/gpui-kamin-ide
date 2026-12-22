import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { connect, mocks } from './terminal-fixture.test-support'
import { eventBus } from '../events/bus'
import {
  antigravityAccount,
  antigravityObservedSignIn,
  observeAntigravitySignIn,
  releaseAntigravityHomeForTests,
} from '../pty/antigravity-home'

const reports: unknown[] = []
let unsubscribe: () => void
beforeEach(() => {
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', '/fixture/unused-bridge-home')
  reports.length = 0
  unsubscribe = eventBus.on('*', (event) => {
    if (event.type === 'antigravity:account-updated') reports.push(event.data)
  })
})
afterEach(() => {
  unsubscribe()
  releaseAntigravityHomeForTests()
})

it('clears an earlier refusal and notifies open selectors after a successful console status', async () => {
  observeAntigravitySignIn(false)
  reports.length = 0
  const { process } = await connect('?engine=antigravity&command=status')
  process.emit('data', '\x1b[32mSigned in a')
  process.emit('data', 's test@example.invalid (Google OAuth).\x1b[0m\r\n')
  expect(antigravityObservedSignIn()).toBe(false)
  process.emit('exit', { exitCode: 0 })
  expect(antigravityObservedSignIn()).toBe(true)
  expect(reports).toEqual([{ engine: 'antigravity', loggedIn: true }])
  // The dashboard immediately requests a fresh reading after the event.
  expect(antigravityAccount(true).loggedIn).toBe(true)
  expect(antigravityObservedSignIn()).toBe(true)
  expect(reports).toEqual([{ engine: 'antigravity', loggedIn: true }])
  expect(mocks.spawn).toHaveBeenCalledOnce()
})

it.each([
  ['status', 1, "Error: not signed in; run 'agy login' to sign in", false],
  ['login', 0, '', true],
  ['logout', 0, '', false],
] as const)('publishes the result of %s for all open chats', async (action, exitCode, output, expected) => {
  const { process } = await connect('?engine=antigravity&command=' + action)
  process.emit('data', output)
  process.emit('exit', { exitCode })
  expect(antigravityObservedSignIn()).toBe(expected)
  expect(reports).toEqual([{ engine: 'antigravity', loggedIn: expected }])
})

it.each([
  ['status', 1, 'User location is not supported for the API use.'],
  ['status', 0, 'Unknown response'],
  ['status', 1, 'Signed in as test@example.invalid (Google OAuth).'],
  ['logout', 1, 'cancelled'],
  ['interactive', 0, 'Signed in as test@example.invalid (Google OAuth).'],
] as const)('ignores inconclusive or unrelated output of %s (%s)', async (action, exitCode, output) => {
  const { process } = await connect('?engine=antigravity&command=' + action)
  process.emit('data', output)
  process.emit('exit', { exitCode })
  expect(antigravityObservedSignIn()).toBeNull()
  expect(reports).toEqual([])
})

it('does not accept a login killed by a signal even when the PTY exit code is zero', async () => {
  const { process } = await connect('?engine=antigravity&command=login')
  process.emit('exit', { exitCode: 0, signal: 15 })
  expect(reports).toEqual([])
})
