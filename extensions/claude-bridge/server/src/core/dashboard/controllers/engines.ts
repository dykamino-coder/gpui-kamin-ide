import type { Hono } from 'hono'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'
import { ADMIN_ENGINES, isDashboardEngineId } from '../../engine/engines'
import { engineCliStatus } from '../../engine/cli-status'
import { engineEnabled, setEngineEnabled } from '../../engine/engine-enablement'
import { claudeAuth } from '../../engine/engine-auth'
import { codexRuntime } from '../../codex/codex-runtime'
import { denyApiToken } from '../authz'

export const engineAdminDeps = {
  cli: engineCliStatus,
  enabled: engineEnabled,
  setEnabled: setEngineEnabled,
  account: async (id: DashboardEngineId, fresh: boolean): Promise<DashboardEngine['account']> => {
    if (id === 'antigravity') return { loggedIn: false, error: null }
    if (id === 'claude') return { loggedIn: (await claudeAuth().status({ fresh })).loggedIn, error: null }
    const status = await codexRuntime().accountStatus({ fresh })
    return { loggedIn: status.checkFailed ? null : status.loggedIn, error: status.error?.message ?? null }
  },
}

export function registerEngineRoutes(api: Hono, deps = engineAdminDeps): void {
  api.get('/api/dashboard/engines', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const fresh = c.req.query('force') === 'true'
    const engines = await Promise.all(
      ADMIN_ENGINES.map(async (descriptor): Promise<DashboardEngine> => {
        const cli = await deps
          .cli(descriptor.id, fresh)
          .catch(() => ({ available: false, version: null, reason: 'CLI version check failed' }))
        let account: DashboardEngine['account'] = { loggedIn: null, error: null }
        if (cli.available || !descriptor.runnable) {
          try {
            account = await deps.account(descriptor.id, fresh)
          } catch {
            account = { loggedIn: null, error: 'Account check failed; try refreshing' }
          }
        }
        return {
          id: descriptor.id,
          displayName: descriptor.displayName,
          runnable: descriptor.runnable,
          enabled: deps.enabled(descriptor.id),
          capabilities: descriptor.admin,
          cli,
          account,
        }
      }),
    )
    return c.json({ engines })
  })

  api.put('/api/dashboard/engines/:id', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const id = c.req.param('id')
    if (!isDashboardEngineId(id)) return c.json({ error: 'Unknown engine' }, 404)
    const body = await c.req.json().catch(() => null)
    if (typeof body?.enabled !== 'boolean') return c.json({ error: 'enabled must be a boolean' }, 400)
    try {
      await deps.setEnabled(id, body.enabled)
    } catch {
      return c.json({ error: 'Could not save engine state' }, 500)
    }
    return c.json({ id, enabled: deps.enabled(id) })
  })
}
