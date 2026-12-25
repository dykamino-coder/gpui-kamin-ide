import { listen, shutdown, state } from './session-test-server.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll } from 'vitest'
import { Client, type Frame } from '../../../test-support/session-client'
import { endTestSessions } from '../../../test-support/end-sessions'

const FAKE_CODEX = fileURLToPath(new URL('../../../test-support/fake-codex.mjs', import.meta.url))

let port = 0
let server: import('node:http').Server
let runtimeMod: typeof import('../codex/codex-runtime')
let configMod: typeof import('../config')
let app: import('hono').Hono
// Scripted `claude auth status`: tests here never spawn the real Claude CLI.
let claudeMonitor: import('../engine/engine-auth').ClaudeAuthMonitor

function newRuntime(
  extraEnv: Record<string, string> = {},
  restartPolicy?: import('../codex/codex-restart-history').RestartPolicy,
) {
  return new runtimeMod.CodexRuntime({
    restartPolicy,
    home: path.join(state.home, 'codex-home'),
    command: { command: process.execPath, args: [FAKE_CODEX] },
    env: { PATH: process.env.PATH ?? '', SystemRoot: process.env.SystemRoot ?? '' },
    extraEnv: { FAKE_CODEX_LOGGED_IN: '1', FAKE_CODEX_LOGIN_DELAY_MS: '50', ...extraEnv },
  })
}

async function createChat(client: Client, extra: Frame | Record<string, unknown> = {}) {
  client.send({ type: 'session:create', token: 'tok-a', protocolVersion: 1, cwd: '/work/project', ...extra })
  return client.next((f) => f.type === 'session:created' || f.type === 'session:error')
}

async function say(client: Client, message: string, submissionId: string) {
  const from = client.frames.length
  client.send({ type: 'session:submitText', data: message, submissionId })
  const receipt = await client.next((f) => f.type === 'session:submission' && f.id === submissionId, 10_000, from)
  return receipt
}

beforeAll(async () => {
  configMod = await import('../config')
  runtimeMod = await import('../codex/codex-runtime')
  runtimeMod.setCodexRuntimeForTests(newRuntime())
  const engineAuthMod = await import('../engine/engine-auth')
  const { eventBus } = await import('../events/bus')
  claudeMonitor = new engineAuthMod.ClaudeAuthMonitor({
    probe: async () => ({ loggedIn: false }),
    onChange: (loggedIn) => eventBus.emit('claude:account-updated', { engine: 'claude', loggedIn }),
  })
  claudeMonitor.record({ loggedIn: false })
  engineAuthMod.setClaudeAuthForTests(claudeMonitor)
  const { registerCodexAccountRoutes } = await import('../dashboard/controllers/codex-account')
  ;({ app, server, port } = await listen(async (router) => {
    router.route('/', (await import('../sync/routes')).createSyncRoutes())
    registerCodexAccountRoutes(router, () => runtimeMod.codexRuntime())
  }))
}, 30_000)

afterEach(async () => {
  await endTestSessions()
  await Client.closeAll()
})
afterAll(() => shutdown(server, () => runtimeMod.shutdownCodexRuntime()), 30_000)

const rpcCalls = (method: string) =>
  fs
    .readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, any>)
    .filter((record) => record.method === method)
const after = (client: Client, from: number) => (e: Record<string, any>) =>
  client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from

export {
  state,
  port,
  runtimeMod,
  configMod,
  app,
  claudeMonitor,
  newRuntime,
  createChat,
  say,
  rpcCalls,
  after,
  FAKE_CODEX,
}
