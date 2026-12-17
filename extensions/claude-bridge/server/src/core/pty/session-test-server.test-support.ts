// One loopback server and isolated user home per Vitest file. Only identity and
// DuckDB are mocked. Session WebSocket, hook routes and MCP run through Bridge.
import 'reflect-metadata'
import { createServer } from 'node:http'
import type { Socket } from 'node:net'
import { vi } from 'vitest'
import { Client } from '../../../test-support/session-client'
import { removeSessionHome } from '../../../test-support/session-home'
import { config } from '../config'
import { Hono } from 'hono'
import { getRequestListener } from '@hono/node-server'
import { handleMcpRequest, handleMcpGet, handleMcpDelete } from './mcp-http-handler'
import { attachSessionWebSocket } from './session-ws'
import { installUpgradeHandler } from '../server/ws'
import { createHooksRoutes } from '../hooks/routes'

const state = vi.hoisted(() => {
  const nodeOs = require('node:os') as typeof import('node:os')
  const nodePath = require('node:path') as typeof import('node:path')
  const nodeFs = require('node:fs') as typeof import('node:fs')
  // This cwd is repeated in the session-directory slug. Keep enough room for
  // native Windows APIs beneath the runner's and worker's private homes.
  const home = nodeFs.mkdtempSync(nodePath.join(nodeOs.tmpdir(), 's-'))
  return {
    home,
    agentSettings: new Map<string, string>(),
    sessionTokens: [] as unknown[][],
  }
})

vi.mock('os', async (original) => {
  const real = await original<typeof import('os')>()
  return { ...real, default: { ...real, homedir: () => state.home }, homedir: () => state.home }
})
vi.mock('node:os', async (original) => {
  const real = await original<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => state.home }, homedir: () => state.home }
})
vi.mock('../auth/tokens', () => ({
  resolveToken: async (token: string) =>
    token === 'tok-a'
      ? { userName: 'alice', tokenId: 'tid-a' }
      : token === 'tok-b'
        ? { userName: 'bob', tokenId: 'tid-b' }
        : null,
}))
vi.mock('../stats/database/lifecycle', () => ({
  getDataDir: () => require('node:path').join(state.home, 'data'),
  getDb: async () => ({
    run: async (sql: string, params: unknown[] = []) => {
      if (sql.includes('INSERT INTO user_agent_settings')) state.agentSettings.set(String(params[0]), String(params[1]))
      if (sql.includes('INSERT INTO session_tokens')) state.sessionTokens.push(params)
    },
    runAndReadAll: async (sql: string, params: unknown[] = []) => ({
      getRowObjects: () =>
        sql.includes('user_agent_settings') && state.agentSettings.has(String(params[0]))
          ? [{ default_engine: state.agentSettings.get(String(params[0])) }]
          : [],
    }),
  }),
}))
vi.mock('../stats/database/write-lock', () => ({ withStatsWrite: async (fn: () => Promise<unknown>) => fn() }))

export { state }

const connections = new WeakMap<ReturnType<typeof createServer>, Set<Socket>>()

export async function listen(configure: (app: import('hono').Hono) => void | Promise<void>) {
  const app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.get('/mcp/:sessionId', handleMcpGet)
  app.delete('/mcp/:sessionId', handleMcpDelete)
  await configure(app)
  app.route('/', createHooksRoutes())
  const server = createServer(getRequestListener(app.fetch))
  const sockets = new Set<Socket>()
  connections.set(server, sockets)
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP socket')
  config.port = address.port
  attachSessionWebSocket(server)
  installUpgradeHandler(server)
  return { server, port: address.port, app }
}

export async function shutdown(server: ReturnType<typeof createServer>, stopEngine?: () => Promise<void>) {
  try {
    await Client.closeAll()
    await (await import('./session-core')).shutdownAll()
    await stopEngine?.()
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      // External clients are outside Client's registry. HTTP close does not
      // close upgraded WebSockets or a still-open MCP event stream.
      for (const socket of connections.get(server) ?? []) socket.destroy()
    })
    connections.delete(server)
    await removeSessionHome(state.home)
  }
}
