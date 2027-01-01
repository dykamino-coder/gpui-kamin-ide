import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach } from 'vitest'
import type { ExternalMcpServerConfig } from '../../../shared/types'
import { newServerState } from '../server-state'
import type { McpServerState, TransportContext } from './context'

const states: McpServerState[] = []
const directories: string[] = []

/** A folder that goes with the test. */
export function tempDir(prefix: string): string {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  directories.push(directory)
  return directory
}

/** A connector on its way to connect, what it logs and the context of its transport. */
export function connecting(config: Partial<ExternalMcpServerConfig> & { pluginId?: string }, context: Partial<TransportContext> = {}) {
  const state = newServerState({ id: 's', name: 'fixture', enabled: true, ...config } as ExternalMcpServerConfig)
  state.status = 'connecting'
  states.push(state)
  const logs: string[] = []
  const ctx = {
    servers: new Map([[state.config.id, state]]),
    appendLog: (_id: string, _level: string, msg: string) => logs.push(msg),
    notifyChanged: () => {},
    onToolsChanged: null,
    handleServerMessage: (_id: string, msg: { id: number }) => answered(state, msg),
    ...context,
  } as unknown as TransportContext
  return { ctx, state, logs }
}

/** The reply of a server reaches the request that waits for it. */
export function answered(state: McpServerState, msg: { id: number }): void {
  const pending = state.pendingRequests.get(msg.id)
  state.pendingRequests.delete(msg.id)
  pending?.resolve(msg)
}

// A launcher passes the end of its input on to the server; a signal would stop
// the launcher alone. The folder can be deleted once the process is gone.
afterEach(async () => {
  await Promise.all(states.splice(0).map(async ({ process: server }) => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return
    const closed = once(server, 'close')
    server.stdin?.end()
    const late = setTimeout(() => server.kill(), 1000)
    await closed
    clearTimeout(late)
  }))
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true })
})
