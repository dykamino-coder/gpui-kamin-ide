import { h, root, sessions, exits, servers } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { expect } from 'vitest'
import { Hono } from 'hono'
// Keep every runtime dependency in the same module graph, including after a
// simulated server restart. Initial loading happens outside scenario watchdogs.
async function loadRuntime() {
  const [driver, gateway, core, http, tasks, hooks, input] = await Promise.all([
    import('./antigravity-launch'),
    import('./session-mcp-call'),
    import('./session-core'),
    import('./mcp-http-handler'),
    import('./mcp-tasks'),
    import('../hooks/routes'),
    import('./session-input-coordinator'),
  ])
  return { driver, gateway, core, http, tasks, hooks, input }
}
let runtime = await loadRuntime()
export async function reloadRuntime() {
  runtime = await loadRuntime()
}
import type { EngineLaunch } from './engine-driver'
import type { PtySession } from '../types/pty'

interface StartOptions {
  resume?: PtySession
  deferred?: boolean
  dir?: string
  cwd?: string
  /** null: no `--model`, as a resume that restores the chat's pick. */
  model?: string | null
  effort?: string
  /** false: do not wait for the prompt (a CLI stopped before it). */
  prompt?: boolean
  /** More of the chat's launch config (permission mode, extra flags). */
  config?: Partial<EngineLaunch['config']>
  registered?: (session: PtySession) => void
}

/** The test server is Bridge on config.port: the real MCP gateway
 *  (mcp-http-handler.ts) and the shared hook route (hooks/routes.ts) that agy
 *  hooks reach through the relay. */
async function bridgeServer() {
  if (servers.length) return
  runtime.tasks.startMcpTaskDelivery(() => [...runtime.core.sessions.values()])
  const app = new Hono()
  app.post('/mcp/:sessionId', runtime.http.handleMcpRequest)
  app.route('/', runtime.hooks.createHooksRoutes())
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const response = await app.fetch(
      new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers: req.headers as Record<string, string>,
        ...(raw ? { body: raw } : {}),
      }),
    )
    res.writeHead(response.status, Object.fromEntries(response.headers))
    res.end(await response.text())
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  servers.push(server)
  h.port = (server.address() as { port: number }).port
}
async function start(options: StartOptions = {}) {
  const { resume, deferred = false } = options
  await bridgeServer()
  const messages: Record<string, any>[] = []
  let session!: PtySession
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => {
      const message = JSON.parse(raw)
      messages.push(message)
      if (message.type === 'mcp:call')
        queueMicrotask(() => {
          if (message.input.file_path === 'denied.txt')
            runtime.gateway.handleMcpDenied(message.requestId, 'Denied on client')
          else
            runtime.gateway.handleMcpResponse(message.requestId, {
              content: [{ type: 'text', text: 'Client file content' }],
            })
        })
    },
  }
  let output = ''
  const launch: EngineLaunch = {
    ws: ws as never,
    userName: 'fixture',
    tokenId: 'fixture',
    sessionId: `fake-${sessions.length}-${Math.random().toString(36).slice(2)}`,
    settingsDir: resume?.settingsDir ?? options.dir ?? path.join(root, 'session'),
    settingsDirSource: resume ? 'reuse' : 'fresh',
    ownsSettingsDir: !resume,
    config: {
      engine: 'antigravity',
      ...(options.model === null ? {} : { model: options.model ?? 'fake-google-model' }),
      ...(options.effort ? { effort: options.effort } : {}),
      ...(options.cwd ? { cwd: options.cwd } : {}),
      resumeConversationId: resume?.cliConversationId ?? undefined,
      deferTranscript: deferred,
      ...options.config,
      carryRegistrations: {
        // Внешний инструмент клиента; Read — встроенный инструмент шлюза.
        registeredTools: [{ name: 'ClientLookup', description: 'Client lookup', inputSchema: { type: 'object' } }],
        registeredResources: [],
        registeredResourceTemplates: [],
        registeredPrompts: [],
      },
    },
    requestedResumeId: resume?.cliConversationId ?? undefined,
    resumeNotFound: false,
    manifest: null,
    host: {
      register: (s) => {
        session = s
        sessions.push(s)
        s.pty.onData((data) => {
          output += data
        })
        exits.set(s, new Promise<void>((resolve) => s.pty.onExit(() => resolve())))
        s.engine = 'antigravity'
        runtime.core.sessions.set(s.id, s)
        options.registered?.(s)
      },
      // The core's own finalizer: the exited session leaves the registry (the
      // gateway looks a live one up by endpoint) and SessionEnd settles with
      // session:closed, as the production host wires it (session-runtime.core.ts).
      finalizeExit: (id, exitCode) => runtime.core.finalizeSessionTeardown(id, 'pty-exit', exitCode),
      recordCompactLink: () => {},
      followCompactLinks: (id) => id,
      cleanupSessionDir: () => {},
    },
  }
  session = await runtime.driver.antigravityDriver.launch(launch)
  if (options.prompt !== false) {
    await expect.poll(() => output, { timeout: 15000 }).toContain('? for shortcuts')
    // Bridge's own /mcp at agy's first prompt (loadBridgeTools) ends before a test types into agy.
    const { getSessionInputSnapshot } = runtime.input
    await expect
      .poll(
        () =>
          session.mcpInitialized === true &&
          output.lastIndexOf('? for shortcuts') > output.lastIndexOf('MCP Servers') &&
          getSessionInputSnapshot(session).promptReady &&
          getSessionInputSnapshot(session).activeKind === null,
        {
          timeout: 15000,
        },
      )
      .toBe(true)
  }
  return { session, messages, output: () => output, projection: () => h.watches.at(-1)! }
}

const exited = (session: PtySession) => exits.get(session)!

/** The shared account signed in: agy's token file in the shared home (invented content). */
const signIn = () => {
  const file = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'fake-token')
}

const write = (session: PtySession) => (text: string) => {
  session.pty.write(text)
  return true
}
const named = async (session: PtySession) =>
  expect.poll(() => session.cliConversationId, { timeout: 15000 }).toBeTruthy()

export { start, exited, signIn, write, named }
