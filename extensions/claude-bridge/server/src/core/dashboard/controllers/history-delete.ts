import type { Hono } from 'hono'
import { clearAll, clearTelemetryForUser, deleteUserRequests } from '../../stats/database/crud'
import { denyApiToken, denyForeignUser } from '../authz'
import { parseDeleteFilter } from './request-log'

export function registerHistoryDeleteRoutes(api: Hono): void {
  // DELETE /api/dashboard/requests -- clear ALL history (requests + stored telemetry) for
  // every user. Admin-only destructive op.
  api.delete('/api/dashboard/requests', async (c) => {
    const denied = denyApiToken(c)
    if (denied) return denied
    // One transaction over every history table: all cleared or none.
    await clearAll()
    return c.json({ ok: true })
  })

  // DELETE /api/dashboard/requests/filter -- delete by filter. A per-user token
  // may only clear its OWN userName; admin may target anyone.
  api.delete('/api/dashboard/requests/filter', async (c) => {
    // Здесь и была потеря данных: фильтр «пользователь + ошибки» сужал только
    // устаревшую таблицу, а затем стирал ВСЕ события и метрики пользователя.
    // Записи телеметрии статус отдельным полем не хранят, поэтому такой фильтр
    // отвергается — молча проигнорированный фильтр в запросе на УДАЛЕНИЕ и
    // есть потеря данных (INC-2026-0016).
    const parsed = parseDeleteFilter({
      userName: c.req.query('userName'),
      status: c.req.query('status'),
      endpoint: c.req.query('endpoint'),
    })
    if (!parsed.ok) return c.json({ error: parsed.error }, 400)
    const { userName } = parsed.value
    const denied = denyForeignUser(c, userName)
    if (denied) return denied
    const legacy = await deleteUserRequests(userName)
    const telemetry = await clearTelemetryForUser(userName)
    // Счёт описывает то, что действительно удалено, по каждому набору.
    return c.json({ ok: true, deleted: legacy + telemetry.events, ...telemetry, legacy })
  })
}
