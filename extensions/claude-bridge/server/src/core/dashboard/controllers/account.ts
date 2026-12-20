// ============================================================================
// Dashboard account & auth-status endpoints
// ============================================================================

import { claudeInvocation } from '../../pty/dev-cli'
import type { Hono } from 'hono'
import { eventBus } from '../../events/bus'
import { claudeAuth } from '../../engine/engine-auth'
import { readClaudeLocalInfo } from '../helpers/system-info'
import { TtlCache } from '../../utils/ttl-cache'
import { accountRequestError } from '../../engine/account-error'

const accountCache = new TtlCache<Record<string, unknown>>(5 * 60 * 1000)

type LocalInfo = ReturnType<typeof readClaudeLocalInfo>

/** `loginExpiresAt` (CLI 2.1.320+) is when the stored claude.ai sign-in ends,
 *  as an ISO timestamp, or null. `expiresAt` is the short-lived OAuth access
 *  token, which the CLI refreshes on its own. Older CLIs omit the field. */
export function loginExpiresAtFrom(parsed: unknown): string | null {
  const value = (parsed as { loginExpiresAt?: unknown } | null)?.loginExpiresAt
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null
}

export function accountFromAuthStatus(parsed: Record<string, any>, localInfo: LocalInfo): Record<string, unknown> {
  return {
    email: parsed.email || parsed.accountEmail || localInfo.email || null,
    plan: parsed.plan || parsed.accountPlan || localInfo.plan || null,
    organization: parsed.organization || null,
    expiresAt: localInfo.expiresAt || null,
    loginExpiresAt: loginExpiresAtFrom(parsed),
    displayName: localInfo.displayName || null,
  }
}
const authCache = new TtlCache<{ loggedIn: boolean; authMethod?: string; apiProvider?: string }>(2 * 60 * 1000)

export async function loadDashboardAccount(
  force = false,
  knownStatus?: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (knownStatus) return accountFromAuthStatus(knownStatus, readClaudeLocalInfo())
  const cached = accountCache.get(force)
  if (cached) return cached

  // Use local Claude files + CLI auth status
  const localInfo = readClaudeLocalInfo()

  try {
    const { execFile } = await import('child_process')
    const { promisify } = await import('util')
    const execFileAsync = promisify(execFile)
    const cli = claudeInvocation(['--dangerously-skip-permissions', 'auth', 'status'])
    const { stdout } = await execFileAsync(cli.command, cli.args, {
      timeout: 10000,
      env: { ...process.env, HOME: process.env.HOME || '/home/bridge' },
    })
    const parsed = JSON.parse(stdout.trim())

    const account = accountFromAuthStatus(parsed, localInfo)
    accountCache.set(account)
    eventBus.emit('account:updated', account)
    return account
  } catch (err) {
    const fallback = {
      email: localInfo.email || null,
      plan: localInfo.plan || null,
      organization: null,
      expiresAt: localInfo.expiresAt || null,
      loginExpiresAt: null,
      displayName: localInfo.displayName || null,
      error: accountRequestError(err, 'Account check'),
    }
    if (!accountCache.get()) accountCache.set(fallback)
    return fallback
  }
}

export function registerAccountRoutes(api: Hono): void {
  api.get('/api/dashboard/account', async (c) => c.json(await loadDashboardAccount(c.req.query('force') === 'true')))

  // GET /api/dashboard/auth-status -- check if Claude CLI is authenticated
  // Cached for 2 minutes
  api.get('/api/dashboard/auth-status', async (c) => {
    const force = c.req.query('force') === 'true'

    const cachedAuth = authCache.get(force)
    if (cachedAuth) return c.json(cachedAuth)

    try {
      const { execFile } = await import('child_process')
      const { promisify } = await import('util')
      const execFileAsync = promisify(execFile)
      const cli = claudeInvocation(['--dangerously-skip-permissions', 'auth', 'status'])
      const { stdout, stderr } = await execFileAsync(cli.command, cli.args, {
        timeout: 10000,
        env: { ...process.env, HOME: process.env.HOME || '/home/bridge' },
      })
      const trimmed = stdout.trim()
      if (!trimmed) {
        const fallback = {
          loggedIn: false,
          error: `Empty stdout from \`claude auth status\`. stderr: ${(stderr || '').slice(0, 200)}`,
        }
        authCache.set(fallback as any)
        return c.json(fallback)
      }
      let parsed: any
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        const fallback = { loggedIn: false, error: `claude auth status returned non-JSON: ${trimmed.slice(0, 200)}` }
        authCache.set(fallback as any)
        return c.json(fallback)
      }
      const status = {
        loggedIn: parsed.loggedIn === true,
        authMethod: parsed.authMethod || undefined,
        apiProvider: parsed.apiProvider || undefined,
      }
      authCache.set(status)
      // Model selectors in open chats follow the dashboard's sign-in check.
      claudeAuth().record(status, 'summary')
      return c.json(status)
    } catch (err) {
      const fallback = { loggedIn: false, error: err instanceof Error ? err.message : 'Auth check failed' }
      authCache.set(fallback as any)
      return c.json(fallback)
    }
  })
}
