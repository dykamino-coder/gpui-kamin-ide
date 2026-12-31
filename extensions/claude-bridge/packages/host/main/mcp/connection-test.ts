// The Test button of a connector, with a trace of the attempt in its log.
import { awaitsConsent } from './project-consent'
import type { McpTestLogEntry } from './test-log'
import type { McpServerState } from './transports/context'
import { errorText } from '@kamin/bridge-contracts/error-text'

interface ConnectionTestDeps {
  servers: ReadonlyMap<string, McpServerState>
  connect(): Promise<unknown>
  ping(): Promise<unknown>
  clearLog(): void
  log(level: McpTestLogEntry['level'], msg: string): void
}

/** Test connection to a server. Clears the previous log so the user gets
 *  a clean trace of THIS attempt (otherwise repeated Tests accumulate and
 *  it's unclear which lines are fresh). */
export async function testConnection(deps: ConnectionTestDeps, id: string): Promise<{ ok: boolean; tools: string[]; error?: string }> {
  const waiting = deps.servers.get(id)?.config
  if (waiting && awaitsConsent(waiting)) return { ok: false, tools: [], error: 'Allow this server first.' }
  deps.clearLog()
  deps.log('info', '[test] starting connection test')
  try {
    // Probe the existing transport without replacing its live process or
    // interrupting tool calls. Initial discovery is itself a connection test.
    const current = deps.servers.get(id)
    if (current?.status === 'connected') {
      deps.log('info', '[test] ping existing connection')
      await deps.ping()
    } else {
      await deps.connect()
    }
    const state = deps.servers.get(id)
    const ok = state === current && state?.status === 'connected'
    if (ok) {
      deps.log('info', `[test] ok — ${state?.tools.length ?? 0} tools discovered`)
    } else {
      deps.log('error', `[test] failed — ${state?.error || 'unknown error'}`)
    }
    return { ok, tools: state?.tools ?? [], error: state?.error }
  } catch (err) {
    const msg = errorText(err)
    deps.log('error', `[test] exception — ${msg}`)
    return { ok: false, tools: [], error: msg }
  }
}
