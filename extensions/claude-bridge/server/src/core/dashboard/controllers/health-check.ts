// ============================================================================
// Dashboard health refresh endpoint
// ============================================================================

import { claudeInvocation } from '../../pty/dev-cli'
import type { Hono } from 'hono'
import { eventBus } from '../../events/bus'
import { getAllSessions } from '../../pty/session-manager'
import { TtlCache } from '../../utils/ttl-cache'
import { engineProcessEnv } from '../../network/process-env'
import { engineCliStatus } from '../../engine/cli-status'

const healthCache = new TtlCache<Record<string, unknown>>(15 * 60 * 1000)

type HealthResult = { ok: boolean; health: Record<string, unknown> }
let checking: Promise<HealthResult> | null = null

/** Asks the CLI for its sign-in and version. A good answer is kept for 15 minutes
 *  unless `force` (the dashboard's button); concurrent callers share one check. */
export function checkHealth(force = false): Promise<HealthResult> {
  const cached = healthCache.get(force)
  if (cached) return Promise.resolve({ ok: true, health: cached })
  checking ??= readHealth(force).finally(() => {
    checking = null
  })
  return checking
}

async function readHealth(force: boolean): Promise<HealthResult> {
  try {
    const { execFile } = await import('child_process')
    const { promisify } = await import('util')
    const execFileAsync = promisify(execFile)
    const authCli = claudeInvocation(['--dangerously-skip-permissions', 'auth', 'status'])

    const env = engineProcessEnv('claude', process.env, { HOME: process.env.HOME || '/home/bridge' })

    const [authResult, versionResult] = await Promise.allSettled([
      execFileAsync(authCli.command, authCli.args, {
        timeout: 10_000,
        env,
      }),
      engineCliStatus('claude', force),
    ])

    if (authResult.status === 'rejected') throw authResult.reason
    const parsed = JSON.parse(authResult.value.stdout.trim())

    const cliVersion = versionResult.status === 'fulfilled' ? (versionResult.value.version ?? 'unknown') : 'unknown'

    const sessions = getAllSessions()
    const health = {
      sdk: parsed.loggedIn === true,
      account: {
        email: parsed.email || parsed.accountEmail,
        plan: parsed.plan || parsed.accountPlan,
      },
      apiPing: null,
      cliVersion,
      sessions: {
        total: sessions.length,
        active: sessions.filter((s) => s.state === 'running').length,
      },
    }
    healthCache.set(health)
    eventBus.emit('health:updated', health)
    return { ok: true, health }
  } catch (err) {
    const health = {
      sdk: false,
      account: null,
      apiPing: null,
      error: err instanceof Error ? err.message : 'Health check failed',
    }
    eventBus.emit('health:updated', health)
    return { ok: false, health }
  }
}

export function registerHealthCheckRoutes(api: Hono): void {
  // POST /api/dashboard/health/refresh -- re-run health check via CLI
  api.post('/api/dashboard/health/refresh', async (c) => {
    const { ok, health } = await checkHealth(c.req.query('force') === 'true')
    return c.json(health, ok ? 200 : 503)
  })
}
