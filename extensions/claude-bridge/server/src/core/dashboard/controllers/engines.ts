import type { Hono } from 'hono'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'
import { ADMIN_ENGINES, engineDescriptor, isDashboardEngineId } from '../../engine/engines'
import { engineCliStatus } from '../../engine/cli-status'
import { engineEnabled, LastEnabledEngineError, setEngineEnabled } from '../../engine/engine-enablement'
import { denyApiToken } from '../authz'

export const engineAdminDeps = {
  cli: engineCliStatus,
  enabled: engineEnabled,
  setEnabled: setEngineEnabled,
  account: async (id: DashboardEngineId, fresh: boolean): Promise<DashboardEngine['account']> => {
    const descriptor = engineDescriptor(id)
    return descriptor.account ? descriptor.account(fresh) : { loggedIn: null, error: null }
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
          color: descriptor.color,
          icon: descriptor.icon,
          console: descriptor.console,
          loginCommand: descriptor.loginCommand,
          accountSource: descriptor.accountSource,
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
    } catch (error) {
      if (error instanceof LastEnabledEngineError) return c.json({ error: error.message }, 409)
      return c.json({ error: 'Could not save engine state' }, 500)
    }
    return c.json({ id, enabled: deps.enabled(id) })
  })
}
