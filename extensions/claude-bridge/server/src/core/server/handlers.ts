// ============================================================================
// Request Handlers - Health endpoint
// ============================================================================

import { statsWriteQueueInfo } from '../stats/database/write-lock'
import type { Context } from 'hono'
import { VERSION, SERVICE_NAME } from '../config'
import { getAllSessions } from '../pty/session-manager'
import { codexRuntime } from '../codex/codex-runtime'
import { mcpTaskDeliveryHealth } from '../pty/mcp-tasks'
import { runtimeDiagnostics } from './runtime-diagnostics'
import { logRuntimeResources } from './runtime-resource-log'

export async function handleHealth(c: Context) {
  const sessions = getAllSessions()
  const activeSessions = sessions.filter((s) => s.state === 'running')
  // `curl -s 'http://127.0.0.1:3456/health?probe=codex'` from the Bridge
  // terminal: who answers codex's hosts (proxy, TLS, OpenAI region) when
  // `codex login` only prints a status code.
  const codexNetwork =
    c.req.query('probe') === 'codex'
      ? await codexRuntime()
          .networkReport()
          .catch(() => undefined)
      : undefined

  const runtime = runtimeDiagnostics(sessions)
  if (c.req.query('resources') === 'log') logRuntimeResources(runtime)

  return c.json({
    status: 'ok',
    service: SERVICE_NAME,
    version: VERSION,
    mode: 'pty',
    runtime,
    sessions: {
      total: sessions.length,
      active: activeSessions.length,
    },
    // Stats writer health: a growing depth or a long-running head is the
    // early signal of a stuck database owner.
    statsWrite: (() => {
      const q = statsWriteQueueInfo()
      return { depth: q.depth, oldestWaitMs: q.oldestWaitMs, headRunningMs: q.head?.runningMs ?? 0 }
    })(),
    // Background task delivery: tasks in retry back-off and consecutive failed
    // scans of the task store (a store outage).
    taskDelivery: mcpTaskDeliveryHealth(),
    ...(codexNetwork ? { codexNetwork } : {}),
  })
}
