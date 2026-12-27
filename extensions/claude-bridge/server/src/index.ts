// ============================================================================
// KBridge — Main Entry Point (PTY mode)
// ============================================================================

import { claudeInvocation } from './core/pty/dev-cli'
import {
  createApp,
  config,
  args,
  attachWebSocket,
  installUpgradeHandler,
  stopAcceptingClients,
  attachTerminalWebSocket,
  cleanupTerminal,
  attachSessionWebSocket,
  shutdownAll,
  startSessionReaper,
  stopSessionReaper,
  startConsoleShrinkSweep,
  eventBus,
  VERSION,
  SERVICE_NAME,
} from './core'
import type { HealthCheck } from './core'
import type { Server } from 'node:http'
import { errorLog } from './core/logging'
import { installCrashPolicy } from './core/server/crash-policy'
import { listen } from './core/server/listen'
import { getSetting } from './core/config/settings'
import { engineProcessEnv } from './core/network/process-env'
import { initializeOutboundTls } from './core/proxy/outbound-tls'
import { startEngineProxy } from './core/network/shared-proxy'
import { registeredTimers } from './core/utils/registered-timers'

const { setTimeout } = registeredTimers('index')
// --help
if (args.help) {
  console.log(`
${SERVICE_NAME} v${VERSION}
Usage: open-claude-bridge [options]
Options:
  -p, --port <port>       Server port (default: 3456)
  -H, --host <host>       Server host (default: 127.0.0.1)
  -d, --debug             Enable debug logging to logs/
  -v, --verbose           Enable verbose logging (all events)
  --log-level <level>     Log level: error, warn, info, debug, verbose (default: error)
  -h, --help              Show this help

Architecture:
  Claude CLI runs as PTY sessions on the server.
  MCP tools are executed on the user's machine via the KaminIDE VSIX bridge host.
  Dashboard: http://HOST:PORT/ui

Config priority: CLI args > env vars > opencode.json > defaults

Environment variables (fallback):
  CLAUDE_PROXY_PORT           Server port
  CLAUDE_PROXY_HOST           Server host
  CLAUDE_PROXY_LOG_LEVEL      Log level (error/warn/info/debug/verbose)
  CLAUDE_PROXY_HTTP_PROXY     HTTP proxy for Claude Code
  CLAUDE_PROXY_HTTPS_PROXY    HTTPS proxy for Claude Code
  CLAUDE_PROXY_CA_CERT        PEM corporate CA bundle for server and CLI
  BRIDGE_TLS_VERIFY=1         Enable server outbound certificate verification (default: off)
  DEBUG=1                     Debug logging
  VERBOSE=1                   Verbose logging

Dashboard: http://HOST:PORT/ui
`)
  process.exit(0)
}

// node-pty adds process exit listeners per PTY; raise limit to accommodate
process.setMaxListeners(50)

let server: Server | null = null

async function startup(): Promise<void> {
  // First of all: a taken port ends the start before the database is touched.
  const { server: nodeServer, ready } = await listen(config.port, config.host)
  server = nodeServer
  // Initialize DuckDB (migrates from SQLite proxy.db on first boot).
  try {
    const { initStatsDb } = await import('./core/stats/database/lifecycle')
    await initStatsDb()
  } catch (e) {
    console.warn(`[bridge] DuckDB unavailable (${e instanceof Error ? e.message : e}), running without persistence`)
  }
  // Prime caches that need an initial DB read so sync hot paths
  // (Bearer auth, settings injection) work without awaiting.
  try {
    const { primeTokenCache } = await import('./core/auth/tokens')
    await primeTokenCache()
  } catch {
    /* cache will lazy-load on first call */
  }
  try {
    const { primeSettingsCache } = await import('./core/config/settings')
    await primeSettingsCache()
  } catch {
    /* cache will lazy-load on first call */
  }

  initializeOutboundTls(getSetting('caCert'))
  await startEngineProxy()

  const app = createApp()

  // Attach WebSocket servers (noServer mode — register routes)
  attachWebSocket(nodeServer) // /ws/dashboard
  attachTerminalWebSocket(nodeServer) // /ws/terminal
  attachSessionWebSocket(nodeServer) // /ws/session (PTY + MCP)
  // Install central upgrade handler AFTER all WS routes are registered
  installUpgradeHandler(nodeServer)
  ready(app.fetch)

  // The JSONL → DuckDB sweeper: catches up with ~/.claude/projects/ now, then every 5 min.
  try {
    const { startJsonlSweeper } = await import('./core/stats/jsonl-sweeper')
    startJsonlSweeper()
  } catch (e) {
    console.warn(`[bridge] jsonl-sweeper unavailable: ${e instanceof Error ? e.message : e}`)
  }

  // Dashboard stats rollup: one-time background build from existing events,
  // then incremental per-session refresh. Never blocks startup.
  void import('./core/stats/database/rollup')
    .then(({ startRollupBuild }) => startRollupBuild())
    .catch((e) => console.warn(`[bridge] stats rollup build failed: ${e instanceof Error ? e.message : e}`))

  // DB maintenance: daily retention (old unread otel/error rows, then CHECKPOINT) and
  // compaction past a threshold (reclaims the high-water mark historic churn left).
  try {
    const { startDbMaintenance } = await import('./core/stats/database/maintenance')
    startDbMaintenance()
    // One-time removal of user-input rows duplicated by transcript replay
    // (INC-2026-0078); runs in the exclusive maintenance window, off boot path.
    const { runRequestsDedupeAtBoot } = await import('./core/stats/database/requests-dedupe')
    void runRequestsDedupeAtBoot()
  } catch (e) {
    console.warn(`[bridge] db-maintenance unavailable: ${e instanceof Error ? e.message : e}`)
  }

  // The user's own ~/.claude/CLAUDE.md stays as it is; only text an older Bridge wrote there goes.
  const { removeBridgeGlobalClaudeMd } = await import('./core/pty/global-claude-md')
  removeBridgeGlobalClaudeMd()
  const { startCredentialCleanup } = await import('./core/pty/credential-leftovers')
  startCredentialCleanup()

  const base = `http://${config.host}:${config.port}`
  console.log(`[bridge] Server running at ${base}`)
  console.log(`[bridge] Dashboard: ${base}/ui`)
  console.log(`[bridge] Mode: PTY sessions (client-host MCP)`)
  console.log(`[bridge] Tokens: Create user tokens at ${base}/ui#/tokens`)

  // Start session reaper (cleanup idle/expired sessions)
  startSessionReaper()

  // Opt-in: shrink the PTY of sessions whose console nobody is watching
  // (BRIDGE_IDLE_CONSOLE_SHRINK=1) — cuts the Ink-TUI repaint volume our output
  // hot-path processes. No-op unless the env flag is set.
  startConsoleShrinkSweep()

  // Check auth status with retries for slow CLI startup
  const startupHealthCheck = async (attempt: number): Promise<void> => {
    try {
      const { execFile } = await import('child_process')
      const { promisify } = await import('util')
      const execFileAsync = promisify(execFile)
      const env = engineProcessEnv('claude', process.env, { HOME: process.env.HOME || '/home/bridge' })
      const cli = claudeInvocation(['--dangerously-skip-permissions', 'auth', 'status'], 'claude')
      const { stdout } = await execFileAsync(cli.command, cli.args, {
        timeout: 10_000,
        env,
      })
      const parsed = JSON.parse(stdout.trim())
      if (!parsed.loggedIn) {
        if (attempt < 3) {
          const delay = attempt === 1 ? 10_000 : 30_000
          console.log(`[bridge] Not authenticated yet — retrying in ${delay / 1000}s (attempt ${attempt}/3)`)
          setTimeout(() => startupHealthCheck(attempt + 1), delay)
          return
        }
        console.log('[bridge] Not authenticated after 3 attempts')
        eventBus.emit('health:updated', {
          sdk: false,
          account: null,
          apiPing: null,
          error: 'Not authenticated',
        } as HealthCheck)
        return
      }

      // Auth OK
      const account = {
        email: parsed.email || parsed.accountEmail,
        plan: parsed.plan || parsed.accountPlan,
      }
      eventBus.emit('health:updated', { sdk: true, account, apiPing: null })
      console.log(`[bridge] Claude authenticated${account.email ? ` (${account.email})` : ''}`)
    } catch (err) {
      if (attempt < 3) {
        const delay = attempt === 1 ? 10_000 : 30_000
        console.log(`[bridge] Health check failed — retrying in ${delay / 1000}s (attempt ${attempt}/3)`)
        setTimeout(() => startupHealthCheck(attempt + 1), delay)
        return
      }
      eventBus.emit('health:updated', {
        sdk: false,
        account: null,
        apiPing: null,
        error: 'Health check failed',
      } as HealthCheck)
      console.error(`[bridge] Health check failed: ${err instanceof Error ? err.message : err}`)
    }
  }
  startupHealthCheck(1)
}

// Hard deadline for a graceful shutdown before we force-exit — see shutdown().
const SHUTDOWN_WATCHDOG_MS = 8_000
let shuttingDown = false
async function shutdown(): Promise<void> {
  // Bound to SIGINT/SIGTERM and the fatal-exception path: a second trigger must
  // not re-run the teardown (double closeDb pool drain, etc.).
  if (shuttingDown) return
  shuttingDown = true
  console.log('\n[bridge] Shutting down...')
  // Hard deadline: an import() or a session's teardown could stall. .unref(): it must not keep us alive.
  setTimeout(() => {
    console.error('[bridge] Shutdown watchdog fired — forcing exit')
    process.exit(1)
  }, SHUTDOWN_WATCHDOG_MS).unref()

  stopAcceptingClients()
  stopSessionReaper()

  // Stop all PTY sessions (each waits for its CLI's exit, bounded by the kill
  // escalation, before its folder goes), reject pending MCP calls, stop the admin consoles
  await Promise.all([shutdownAll(), cleanupTerminal()])

  const { closeStores } = await import('./core/close-stores')
  await closeStores()

  if (server) {
    server.close()
  }

  process.exit(0)
}

// Graceful shutdown handlers
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)

installCrashPolicy(shutdown)

// Start
startup().catch((error) => {
  errorLog('Startup failed', { message: error.message, stack: error.stack })
  console.error(`[bridge] Startup failed: ${error.message}`)
  process.exit(1)
})
