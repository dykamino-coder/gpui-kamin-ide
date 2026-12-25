import type { Hono } from 'hono'
import type { DashboardEngine, DashboardEngineId } from '@kamin/bridge-contracts/dashboard-engines'
import { ADMIN_ENGINES, engineDescriptor, isDashboardEngineId } from '../../engine/engines'
import { engineCliStatus } from '../../engine/cli-status'
import { engineEnabled, LastEnabledEngineError, setEngineEnabled } from '../../engine/engine-enablement'
import { denyApiToken } from '../authz'
import { getUserTimeSeries } from '../../stats/database/aggregates'
import { getDb } from '../../stats/database/lifecycle'
import { derivedSource } from '../../stats/database/rollup-source'
import { emptyAccountSnapshot } from '../../engine/account-snapshot'
import { accountRequestError } from '../../engine/account-error'
import { trustCause } from '../../network/trust-cause'
import { projectAccountSnapshot } from '@kamin/bridge-contracts/engine-observations'
import { observationTime } from '../../engine/observation'
import type { EngineAuthObservation } from '../../engine/admin-driver'

/** The time of a group that was not read: older than any reading. */
const NOT_READ_AT = new Date(0).toISOString()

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
    const result = await db.runAndReadAll(`
      SELECT COUNT(*) FROM (
        SELECT model FROM ${derivedSource('stats_user_model', id)}
        WHERE model IS NOT NULL AND model != ''
        GROUP BY model HAVING SUM(assistant_msgs) > 0
      )`)
    return Number(result.getRows()[0]![0])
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
          const cliAt = ('observedAt' in cli && cli.observedAt) || observationTime()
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
            // An untrusted chain names the re-signing proxy and where to upload its CA.
            account.error = (await trustCause(descriptor.id, account.error)) ?? account.error
          }
          authAt ??= observationTime()
          let statisticsError: string | undefined
          let quotasAt = authAt
          let statisticsAt = authAt
          // A group nobody read now (details skipped while the CLI check
          // fails, or a source the driver does not have) is no newer than any
          // real reading: it must not displace one the cache returns later.
          let modelsAt = NOT_READ_AT
          const absentAt = NOT_READ_AT
          const [details, usage, models] = await Promise.all([
            cli.available
              ? deps
                  .details(descriptor.id, fresh)
                  .catch((error): NonNullable<DashboardEngine['details']> => ({
                    accountSnapshot: emptyAccountSnapshot(accountRequestError(error, 'Account details request')),
                  }))
                  .then((value) => {
                    quotasAt = value.observedAt?.quotas ?? value.accountSnapshot?.observedAt ?? observationTime()
                    return value
                  })
              : Promise.resolve({}),
            deps
              .usage(descriptor.id, start, end)
              .catch((error) => {
                statisticsError = accountRequestError(error, 'Usage history request')
                return undefined
              })
              .then((value) => {
                statisticsAt = observationTime()
                return value
              }),
            descriptor.admin.models === 'history'
              ? deps
                  .historyModels(descriptor.id)
                  .catch(() => undefined)
                  .then((value) => {
                    modelsAt = observationTime()
                    return value
                  })
              : Promise.resolve(undefined),
          ])
          const resultDetails = details as NonNullable<DashboardEngine['details']>
          const enabled = deps.enabled(descriptor.id)
          const settingsAt = observationTime()
          const engine: DashboardEngine = {
            id: descriptor.id,
            displayName: descriptor.displayName,
            color: descriptor.color,
            icon: descriptor.icon,
            console: descriptor.console,
            loginCommand: descriptor.loginCommand,
            accountSource: descriptor.accountSource,
            runnable: descriptor.runnable,
            enabled,
            observedAt: {
              auth: authAt,
              quotas: quotasAt,
              settings: settingsAt,
              statistics: statisticsAt,
              models: resultDetails.observedAt?.models ?? modelsAt,
              defaultModel: resultDetails.observedAt?.defaultModel ?? absentAt,
              cli: cliAt,
              network: resultDetails.observedAt?.network ?? absentAt,
            },
            capabilities: descriptor.admin,
            cli,
            account,
            details: {
              ...(models === undefined ? {} : { models }),
              ...details,
              authSnapshot: authSnapshot ?? { email: null, plan: null },
              quotaSnapshot: resultDetails.accountSnapshot ?? emptyAccountSnapshot(),
              usage,
              statisticsError,
            },
          }
          engine.details!.accountSnapshot = projectAccountSnapshot(engine)
          return engine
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
