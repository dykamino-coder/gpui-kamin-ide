import { Hono } from 'hono'
import { addHookAdminRoutes } from './admin-routes'
import { answerCliHook } from './cli-webhook'

export function createHooksRoutes(): Hono {
  const app = new Hono()
  addHookAdminRoutes(app)
  app.post('/api/hooks/:sessionId/:event/:hookId', answerCliHook)
  return app
}
