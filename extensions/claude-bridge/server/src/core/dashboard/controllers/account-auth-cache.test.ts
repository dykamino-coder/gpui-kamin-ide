import 'reflect-metadata'
import { Hono } from 'hono'
import { afterEach, expect, it, vi } from 'vitest'
import { execFile } from 'child_process'
import { promisify } from 'util'
import { ClaudeAuthMonitor, setClaudeAuthForTests } from '../../engine/engine-auth'
import { registerAccountRoutes } from './account'
import { claudeSnapshot } from '../../engine/account-snapshot'
import { accountFromAuthStatus } from './account'

vi.mock('child_process', () => ({ execFile: vi.fn() }))
vi.mock('../helpers/system-info', () => ({ readClaudeLocalInfo: () => ({}) }))
afterEach(() => setClaudeAuthForTests(null))

it.each([false, true].flatMap((summaryFirst) => [false, true].map((secondTab) => ({ summaryFirst, secondTab }))))(
  'preserves complete Claude metadata: summaryFirst=$summaryFirst secondTab=$secondTab',
  async ({ summaryFirst, secondTab }) => {
    let clock = 0
    const account = { loggedIn: true, email: 'owner@example.test', loginExpiresAt: '2027-01-01T00:00:00Z' }
    const full = { loggedIn: true, account }
    const probe = vi.fn(async () => full)
    const monitor = new ClaudeAuthMonitor({ probe, now: () => clock, ttlMs: 1000 })
    setClaudeAuthForTests(monitor)
    Object.defineProperty(execFile, promisify.custom, {
      configurable: true,
      value: async () => ({
        stdout: JSON.stringify({ ...account, authMethod: 'oauth', apiProvider: 'firstParty' }),
        stderr: '',
      }),
    })
    const app = new Hono()
    registerAccountRoutes(app)
    if (!summaryFirst) await monitor.status()
    const response = await app.request('/api/dashboard/auth-status?force=true')
    expect(await response.json()).toEqual({ loggedIn: true, authMethod: 'oauth', apiProvider: 'firstParty' })
    const status = await monitor.status()
    expect(claudeSnapshot(accountFromAuthStatus(status.account ?? {}, {}), null).signInExpiresAt).toBe(
      account.loginExpiresAt,
    )
    expect(probe).toHaveBeenCalledTimes(1)
    clock = 900
    if (secondTab) await app.request('/api/dashboard/auth-status?force=true')
    expect((await monitor.status()).account).toEqual(account)
    clock = 1100
    await monitor.status()
    expect(probe).toHaveBeenCalledTimes(2)
  },
)
