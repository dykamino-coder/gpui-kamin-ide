import type { Hono } from 'hono'
import type { EngineDescriptor } from '../../engine/engine-descriptor'
import { ADMIN_ENGINES } from '../../engine/engines'
import { registeredAdminEngine } from '../../engine/admin-commands'
import { EngineAccountActionError } from '../../engine/admin-driver'
import { denyApiToken } from '../authz'

/** Capability describes the UI; the registered account driver selects execution. */
export function registerEngineAccountRoutes(api: Hono, registry: readonly EngineDescriptor[] = ADMIN_ENGINES): void {
  const root = '/api/engines/:id/account'
  for (const command of ['status', 'login', 'logout', 'cancel', 'limits'] as const) {
    api.on(command === 'status' || command === 'limits' ? 'GET' : 'POST', `${root}/${command}`, async (c) => {
      const denied = denyApiToken(c)
      if (denied) return denied
      let engine: EngineDescriptor
      try {
        engine = registeredAdminEngine(c.req.param('id')!, registry)
      } catch (error) {
        return c.json({ error: (error as Error).message }, 404)
      }
      const driver = engine.accountDriver
      if (!driver || typeof driver[command] !== 'function') {
        return c.json({ error: `Unknown account command "${command}" for engine "${engine.id}"` }, 404)
      }
      try {
        const fresh = c.req.query('force') === 'true'
        switch (command) {
          case 'status':
            return c.json(await driver.status(fresh))
          case 'login':
            return c.json(await driver.login())
          case 'limits':
            return c.json({ limits: await driver.limits(fresh) })
          default:
            await driver[command]()
            return c.json({ ok: true })
        }
      } catch (error) {
        return c.json(
          {
            error:
              error instanceof EngineAccountActionError
                ? error.info
                : { kind: 'other', message: (error as Error).message, detail: '' },
          },
          502,
        )
      }
    })
  }
  api.all(`${root}/*`, (c) => c.json({ error: `Unknown account command for engine "${c.req.param('id')}"` }, 404))
}
