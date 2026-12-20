// ============================================================================
// Dashboard route registration (thin orchestrator)
// ============================================================================

import { Hono } from 'hono'
import { dashboardAuthMiddleware } from '../middleware/dashboard-auth'
import { registerAuthRoutes } from './controllers/auth'
import { registerStatusRoutes } from './controllers/status'
import { registerEngineRoutes } from './controllers/engines'
import { registerEngineAccountRoutes } from './controllers/engine-account'
import { registerStatsRoutes } from './controllers/stats'
import { registerAccountRoutes } from './controllers/account'
import { registerCodexAccountRoutes } from './controllers/codex-account'
import { registerHealthCheckRoutes } from './controllers/health-check'
import { registerSettingsRoutes } from './controllers/settings'
import { registerUserChatRoutes } from './controllers/user-chat'
import { registerUsageRoutes } from './controllers/usage'
import { registerTokenRoutes } from './controllers/tokens'
import { registerSessionRoutes } from './controllers/sessions'
import { registerUserRoutes } from './controllers/users'
import { registerCostRoutes } from './controllers/costs'
import { registerTranscriptExportRoutes } from './controllers/transcripts-export'
import { registerMcpReportRoutes } from './controllers/mcp-report'
import { registerTerminalRoutes } from './controllers/terminal'
import { registerNetworkCheckRoutes } from './controllers/network-check'

export function createDashboardRoutes(): Hono {
  const api = new Hono()

  // Auth routes (login/session check) — must be before auth middleware
  registerAuthRoutes(api)

  // Dashboard auth middleware — protects all other /api/dashboard/* routes
  api.use('/api/dashboard/*', dashboardAuthMiddleware)
  api.use('/api/engines/*', dashboardAuthMiddleware)

  registerStatusRoutes(api)
  registerEngineRoutes(api)
  registerEngineAccountRoutes(api)
  registerStatsRoutes(api)
  registerAccountRoutes(api)
  registerCodexAccountRoutes(api)
  registerHealthCheckRoutes(api)
  registerSettingsRoutes(api)
  registerUserChatRoutes(api)
  registerUsageRoutes(api)
  registerTokenRoutes(api)
  registerSessionRoutes(api)
  registerUserRoutes(api)
  registerCostRoutes(api)
  registerTranscriptExportRoutes(api)
  registerMcpReportRoutes(api)
  registerTerminalRoutes(api)
  registerNetworkCheckRoutes(api)

  return api
}
