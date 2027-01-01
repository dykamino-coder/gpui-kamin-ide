// One loopback server and isolated user home per Vitest file. Only identity and
// DuckDB are mocked. Session WebSocket, hook routes and MCP run through Bridge.
import 'reflect-metadata'
import fs from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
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

export async function listen(configure: (app: import('hono').Hono) => void | Promise<void>) {
  const app = new Hono()
  app.post('/mcp/:sessionId', handleMcpRequest)
  app.get('/mcp/:sessionId', handleMcpGet)
  app.delete('/mcp/:sessionId', handleMcpDelete)
  await configure(app)
  app.route('/', createHooksRoutes())
  return { ...(await serve(app)), app }
}

/** These routes on a socket of their own, as after a start of the server. */
export async function serve(app: Hono) {
  const server = createServer(getRequestListener(app.fetch))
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
  return { server, port: address.port }
}

export async function shutdown(server: ReturnType<typeof createServer>, stopEngine?: () => Promise<void>) {
  try {
    await Client.closeAll()
    await (await import('./session-core')).shutdownAll()
    await stopEngine?.()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await removeSessionHome(state.home)
  }
}

export const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))

/** ChatGPT of this home, run by the fake Codex. */
export function fakeCodexRuntime(
  { CodexRuntime }: typeof import('../codex/codex-runtime'),
  extraEnv: Record<string, string> = {},
  restartPolicy?: import('../codex/codex-restart-history').RestartPolicy,
) {
  return new CodexRuntime({
    restartPolicy,
    home: path.join(state.home, 'codex-home'),
    command: { command: process.execPath, args: [FAKE_CODEX] },
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50', ...extraEnv },
  })
}

/** Antigravity has an account in this home (invented token content). */
export function signInToAntigravity(): void {
  const home = path.join(state.home, 'antigravity-home')
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const token = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
}

/** The fakes in place of the three CLIs, signed in to each. */
export async function signInToAll() {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(state.home, 'sync'))
  signInToAntigravity()
  const runtime = await import('../codex/codex-runtime')
  runtime.setCodexRuntimeForTests(fakeCodexRuntime(runtime))
  const auth = await import('../engine/engine-auth')
  const claude = new auth.ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} })
  claude.record({ loggedIn: true })
  auth.setClaudeAuthForTests(claude)
  return { runtime, claude }
}
