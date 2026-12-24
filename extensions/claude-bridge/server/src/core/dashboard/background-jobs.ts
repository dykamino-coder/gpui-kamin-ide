// The Claude health shown on an open dashboard. Each check starts a Claude process,
// so nothing runs while no dashboard is connected; the first one to connect gets a
// check at once unless the last is still fresh (controllers/health-check.ts). The
// page asks for engine accounts and plan limits itself.

import { warnLog } from '../logging'
import { registeredTimers } from '../utils/registered-timers'
import { checkHealth } from './controllers/health-check'

const { clearInterval, setInterval } = registeredTimers('core.dashboard.background-jobs')

const HEALTH_INTERVAL = 5 * 60 * 1000

let open = 0
let timer: ReturnType<typeof setInterval> | null = null

function refreshHealth(): void {
  void checkHealth().catch((err) => warnLog('Background: health refresh failed', { error: String(err) }))
}

export function dashboardOpened(): void {
  if (open++ > 0) return
  refreshHealth()
  timer = setInterval(refreshHealth, HEALTH_INTERVAL)
  timer.unref?.()
}

export function dashboardClosed(): void {
  if (open === 0 || --open > 0) return
  stopBackgroundJobs()
}

export function stopBackgroundJobs(): void {
  if (timer) clearInterval(timer)
  timer = null
}
