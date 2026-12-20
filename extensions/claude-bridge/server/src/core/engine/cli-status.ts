import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { DashboardEngineId, EngineCliStatus } from '@kamin/bridge-contracts/dashboard-engines'
import { engineDescriptor } from './engines'
import { observationTime } from './observation'

const cache = new Map<DashboardEngineId, { at: number; value: Promise<EngineCliStatus> }>()

/** Version probes only: no install, update or authentication side effects. */
export async function engineCliStatus(id: DashboardEngineId, fresh = false): Promise<EngineCliStatus> {
  const status = await probeEngineCliStatus(id, fresh)
  return process.env.BRIDGE_CLI_INSTALLATION_WARNINGS?.split(',').includes(id)
    ? {
        ...status,
        warning: 'A legacy CLI remains in the account volume and is excluded from PATH. The image CLI is used.',
      }
    : status
}

async function probeEngineCliStatus(id: DashboardEngineId, fresh: boolean): Promise<EngineCliStatus> {
  const probe = engineDescriptor(id).cli
  if (probe.status) return probe.status(fresh)
  const previous = cache.get(id)
  if (!fresh && previous && Date.now() - previous.at < 60_000) return previous.value
  const cli = probe.invocation ? await probe.invocation() : { command: probe.command, args: [...probe.args] }
  const value = promisify(execFile)(cli.command, cli.args, {
    timeout: 5000,
    maxBuffer: 64 * 1024,
    ...(probe.env ? { env: { ...process.env, ...probe.env } } : {}),
    ...('shell' in cli && cli.shell ? { shell: true } : {}),
  })
    .then(({ stdout }) => {
      // Cards show the bare number for every engine: "2.1.328 (Claude Code)" → "2.1.328".
      const line = stdout.trim().split('\n')[0]?.trim() ?? ''
      return {
        available: true,
        version: /\d+(?:\.\d+)+[\w.+-]*/.exec(line)?.[0] ?? (line || null),
        reason: null,
        observedAt: observationTime(),
      }
    })
    .catch((error: NodeJS.ErrnoException) => ({
      available: false,
      version: null,
      reason: error.code === 'ENOENT' ? 'CLI is not installed' : 'CLI version check failed',
      observedAt: observationTime(),
    }))
  cache.set(id, { at: Date.now(), value })
  return value
}
