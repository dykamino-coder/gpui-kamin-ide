import type { Hono } from 'hono'
import type { DashboardEngine, DashboardEngineId } from '../../../shared/dashboard-engines'
import { ADMIN_ENGINES, engineDescriptor, isDashboardEngineId } from '../../engine/engines'
import { engineCliStatus } from '../../engine/cli-status'
import { engineEnabled, LastEnabledEngineError, setEngineEnabled } from '../../engine/engine-enablement'
import { denyApiToken } from '../authz'
import { getUserTimeSeries } from '../../stats/database/aggregates'
import { getDb } from '../../stats/database/lifecycle'
import { engineRollupStats } from '../../stats/database/stats-queries'
import { emptyAccountSnapshot } from '../../engine/account-snapshot'
import { accountRequestError } from '../../engine/account-error'
import { normalizeAccountSnapshot } from '../../../shared/engine-account-snapshot'
import { observationTime } from '../../engine/observation'
import type { EngineAuthObservation } from '../../engine/admin-driver'

export const engineAdminDeps = {
  cli: engineCliStatus,
  enabled: engineEnabled,
  setEnabled: setEngineEnabled,
  account: async (id: DashboardEngineId, fresh: boolean) => {
    const descriptor = engineDescriptor(id)
    return descriptor.driver.account(fresh)
  },
  details: async (id: DashboardEngineId, fresh: boolean) => engineDescriptor(id).driver.details(fresh),
  /** Models an engine with `models: 'history'` is known to have answered with:
   *  the distinct models of its accounted responses. */
  historyModels: async (id: DashboardEngineId) => {
    const db = await getDb()
    const stats = await engineRollupStats(db, { subject: '*', engine: id })
    return new Set(stats['*']?.models.map((model) => model.name)).size
  },
  usage: async (id: DashboardEngineId, start: string, end: string) => {
    const points = await getUserTimeSeries('hour', 0, id, { start, end })
    return points.reduce(
      (sum, p) => ({ inputTokens: sum.inputTokens + p.inputTokens, outputTokens: sum.outputTokens + p.outputTokens }),
      { inputTokens: 0, outputTokens: 0 },
    )
  },
}

export function registerEngineRoutes(api: Hono, deps = engineAdminDeps): void {
  api.get('/api/dashboard/engines', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    const fresh = c.req.query('force') === 'true'
    const requested = c.req.query('engine')
    if (requested && !isDashboardEngineId(requested)) return c.json({ error: 'Unknown engine' }, 400)
    const now = new Date()
    const fallback = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const start = c.req.query('todayStart') ?? fallback.toISOString()
    const end = c.req.query('todayEnd') ?? new Date(fallback.getTime() + 86_400_000).toISOString()
    const span = Date.parse(end) - Date.parse(start)
    if (
      !Number.isFinite(span) ||
      span < 23 * 3_600_000 ||
      span > 25 * 3_600_000 ||
      Math.abs(Date.parse(start) - now.getTime()) > 2 * 86_400_000
    )
      return c.json({ error: 'Invalid today range' }, 400)
    const engines = await Promise.all(
      ADMIN_ENGINES.filter((descriptor) => !requested || descriptor.id === requested).map(
        async (descriptor): Promise<DashboardEngine> => {
          const cli = await deps
            .cli(descriptor.id, fresh)
            .catch(() => ({ available: false, version: null, reason: 'CLI version check failed' }))
          let account: DashboardEngine['account'] = {
            loggedIn: null,
            error: null,
          }
          let authAt: string | undefined
          let authSnapshot: EngineAuthObservation['snapshot']
          if (cli.available || !descriptor.runnable) {
            try {
              const observation = await deps.account(descriptor.id, fresh)
              account = { loggedIn: observation.loggedIn, error: observation.error }
              authAt = observation.observedAt
              authSnapshot = observation.snapshot
            } catch (error) {
              account = { loggedIn: null, error: accountRequestError(error, 'Account check') }
            }
          }
          authAt ??= observationTime()
          const errors: string[] = []
          let quotasAt = authAt
          let statisticsAt = authAt
          const [details, usage, models] = await Promise.all([
            cli.available
              ? deps
                  .details(descriptor.id, fresh)
                  .catch((error) => ({
                    accountSnapshot: emptyAccountSnapshot(accountRequestError(error, 'Account details request')),
                  }))
                  .then((value) => {
                    quotasAt = value.accountSnapshot?.observedAt ?? observationTime()
                    return value
                  })
              : Promise.resolve({}),
            deps
              .usage(descriptor.id, start, end)
              .catch((error) => {
                errors.push(accountRequestError(error, 'Usage history request'))
                return undefined
              })
              .then((value) => {
                statisticsAt = observationTime()
                return value
              }),
            descriptor.admin.models === 'history'
              ? deps.historyModels(descriptor.id).catch(() => undefined)
              : Promise.resolve(undefined),
          ])
          const resultDetails = details as NonNullable<DashboardEngine['details']>
          if (authSnapshot) {
            resultDetails.accountSnapshot = {
              ...(resultDetails.accountSnapshot ?? emptyAccountSnapshot()),
              email: authSnapshot.email,
              plan: authSnapshot.plan,
              tokenExpiresAt: authSnapshot.tokenExpiresAt,
              signInExpiresAt: authSnapshot.signInExpiresAt,
            }
          }
          if (errors.length) {
            const snapshot = resultDetails?.accountSnapshot ?? emptyAccountSnapshot()
            snapshot.errors.push(...errors)
            if (resultDetails) resultDetails.accountSnapshot = snapshot
          }
          resultDetails.accountSnapshot = normalizeAccountSnapshot(
            resultDetails.accountSnapshot ?? emptyAccountSnapshot(),
            account,
            cli,
          )
          const enabled = deps.enabled(descriptor.id)
          const settingsAt = observationTime()
          return {
            id: descriptor.id,
            displayName: descriptor.displayName,
            color: descriptor.color,
            icon: descriptor.icon,
            console: descriptor.console,
            loginCommand: descriptor.loginCommand,
            accountSource: descriptor.accountSource,
            runnable: descriptor.runnable,
            enabled,
            observedAt: { auth: authAt, quotas: quotasAt, settings: settingsAt, statistics: statisticsAt },
            capabilities: descriptor.admin,
            cli,
            account,
            details: { ...(models === undefined ? {} : { models }), ...details, ...(usage ? { usage } : {}) },
          }
        },
      ),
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
    return c.json({ id, enabled: deps.enabled(id), observedAt: observationTime() })
  })
}
