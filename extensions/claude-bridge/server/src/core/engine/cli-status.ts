import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DashboardEngineId, EngineCliStatus } from '../../shared/dashboard-engines'
import { claudeInvocation } from '../pty/dev-cli'
import { codexRuntime } from '../codex/codex-runtime'

const cache = new Map<DashboardEngineId, { at: number; value: Promise<EngineCliStatus> }>()

/** Version probes only: no install, update or authentication side effects. */
export async function engineCliStatus(id: DashboardEngineId, fresh = false): Promise<EngineCliStatus> {
  if (id === 'codex') return codexRuntime().availability({ fresh })
  const previous = cache.get(id)
  if (!fresh && previous && Date.now() - previous.at < 60_000) return previous.value
  const cli = id === 'claude' ? claudeInvocation(['--version']) : { command: 'agy', args: ['--version'] }
  const value = promisify(execFile)(cli.command, cli.args, {
    timeout: 5000,
    maxBuffer: 64 * 1024,
    // Windows cannot execute the fixed Claude .cmd shim without a shell.
    // Both the shim name and --version argument come from this module.
    ...(process.platform === 'win32' && cli.command === 'claude.cmd' ? { shell: true } : {}),
  })
    .then(({ stdout }) => ({ available: true, version: stdout.trim().split('\n')[0]?.trim() || null, reason: null }))
    .catch((error: NodeJS.ErrnoException) => ({
      available: false,
      version: null,
      reason: error.code === 'ENOENT' ? 'CLI is not installed' : 'CLI version check failed',
    }))
  cache.set(id, { at: Date.now(), value })
  return value
}
