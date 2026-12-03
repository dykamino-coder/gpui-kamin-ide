import { afterEach, describe, expect, it, vi } from 'vitest'
import { ClaudeAuthMonitor, runClaudeAuthStatus, setClaudeAuthForTests } from './engine-auth'
import { claudeCardDriver } from './card-drivers'
import { loadDashboardAccount } from '../dashboard/controllers/account'
import { captureUsage } from '../server/utils/usage-capture'

vi.mock('../dashboard/controllers/account', () => ({
  loadDashboardAccount: vi.fn(async () => ({ email: 'test@example.com', plan: 'Max' })),
}))
vi.mock('../server/utils/usage-capture', () => ({ captureUsage: vi.fn(async () => null) }))
vi.mock('../config/settings', () => ({ injectProxyEnv: vi.fn() }))
afterEach(() => {
  setClaudeAuthForTests(null)
  vi.clearAllMocks()
})

describe('Claude card refresh', () => {
  it('caches the complete local account observation with its original read time', async () => {
    const probe = vi.fn(async () => ({ loggedIn: true, account: { email: 'test@example.com' } }))
    setClaudeAuthForTests(new ClaudeAuthMonitor({ probe }))
    const first = await claudeCardDriver.account(true)
    vi.mocked(loadDashboardAccount).mockResolvedValueOnce({ email: 'new@example.com', plan: 'Pro' })
    const cached = await claudeCardDriver.account(false)
    expect(cached).toEqual(first)
    expect(loadDashboardAccount).toHaveBeenCalledTimes(1)
    const refreshed = await claudeCardDriver.account(true)
    expect(refreshed.snapshot?.email).toBe('new@example.com')
    expect(Date.parse(refreshed.observedAt!)).toBeGreaterThan(Date.parse(first.observedAt!))
    expect(loadDashboardAccount).toHaveBeenCalledTimes(2)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('reuses one auth probe when loggedIn=%s, including a normal CLI exit 1', async (loggedIn) => {
    const probe = vi.fn(() =>
      runClaudeAuthStatus(async () => {
        const result = { stdout: JSON.stringify({ loggedIn, email: 'test@example.com' }), stderr: '' }
        if (!loggedIn) throw Object.assign(new Error('exit 1'), result)
        return result
      }),
    )
    setClaudeAuthForTests(new ClaudeAuthMonitor({ probe }))
    expect(await claudeCardDriver.account(true)).toMatchObject({
      loggedIn,
      error: null,
      observedAt: expect.any(String),
    })
    const details = await claudeCardDriver.details(true)
    expect(details.accountSnapshot?.errors).toEqual([])
    expect(probe).toHaveBeenCalledTimes(1)
    expect(loadDashboardAccount).toHaveBeenCalledTimes(loggedIn ? 1 : 0)
    expect(captureUsage).toHaveBeenCalledTimes(loggedIn ? 1 : 0)
  })
})
