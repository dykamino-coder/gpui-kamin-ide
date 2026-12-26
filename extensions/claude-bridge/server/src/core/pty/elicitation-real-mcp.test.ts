// Elicitation and ElicitationResult on both adapters, with nothing of the path
// mocked: a real MCP server process asks, an adapter (codex's app-server
// request, and the gateway's own HTTP route) carries the request to the one
// mechanism (mcp-elicitation.ts), the hooks are real
// processes run through the client relay, and the server process reports the
// answer it received. Only the transport ends are in memory: codex's
// app-server pipe (FakeCodexProcess) and the gateway's HTTP listener (Hono).
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { PtySession } from '../types/pty'

const live = vi.hoisted(() => ({ sessions: new Map<string, unknown>() }))
vi.mock('./session-manager', () => ({ getSession: (id: string) => live.sessions.get(id), sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({
  getSessionWs: (id: string) => (live.sessions.get(id) as PtySession | undefined)?.ws,
}))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))

import { CodexHost } from '../codex/codex-host'
import { CodexElicitations } from '../codex/codex-elicitation'
import { FakeCodexProcess } from '../codex/fixtures/fake-process'
import { clearHookNotices } from '../hooks/hook-notices'
import { clearSession } from '../hooks/registry'
import type { HookSettings } from '../hooks/types'
import { elicitInChat } from './mcp-elicitation'
import { handleMcpRequest } from './mcp-http-handler'
import { handleClientWsMessage } from './client-elicitation'
import { chatSession, loggedHooks, McpServerProcess, registerHooks, until } from './elicitation-real-mcp.test-support'
import { TabElicitations } from '../../../../packages/client/host/elicitations'

type Params = Record<string, unknown>
interface Adapter {
  /** The MCP server name the engine's hooks are matched by. */
  serverName: string
  /** Carries the server's `elicitation/create` the way the engine does; resolves with the MCP answer. */
  forward(params: Params): Promise<unknown>
  /** The engine no longer waits for the request. */
  withdraw(): void
}

/** codex runs the MCP server and forwards its question as an app-server request. */
function codexAdapter(session: PtySession): Adapter {
  const proc = new FakeCodexProcess()
  const elicitations = new CodexElicitations((request, signal) => elicitInChat(session, request, signal))
  new CodexHost(proc).attach('t', {
    onNotification: (method, params) => {
      if (method === 'serverRequest/resolved') elicitations.resolved(params)
    },
    onGap: () => {},
    onExit: () => {},
    onElicitation: (params, id) => elicitations.answer(params, id),
  })
  let id = 40
  return {
    serverName: 'deploy',
    async forward(params) {
      const requestId = ++id
      proc.send({
        id: requestId,
        method: 'mcpServer/elicitation/request',
        params: { threadId: 't', turnId: 'u', serverName: 'deploy', _meta: null, ...params },
      })
      const reply = await until(() => proc.replies().find((r) => r.id === requestId), "codex's reply")
      const { action, content } = reply.result as { action: string; content: unknown }
      return content ? { action, content } : { action }
    },
    withdraw: () => proc.notify('serverRequest/resolved', { threadId: 't', requestId: id }),
  }
}

/** The request reaches the Bridge MCP gateway's own endpoint. */
function gatewayAdapter(session: PtySession): Adapter {
  const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  let request = new AbortController()
  const words: Record<string, string> = { accept: 'accept', deny: 'decline', dismiss: 'cancel' }
  return {
    serverName: 'bridge',
    async forward(params) {
      request = new AbortController()
      try {
        const res = await app.request(`/mcp/${session.id}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
            authorization: `Bearer token-${session.id}`,
          },
          body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'elicitation/create', params }),
          signal: request.signal,
        })
        const text = await res.text()
        const data = text.split('\n').filter((line) => line.startsWith('data:'))
        const json = JSON.parse(data.length ? data.at(-1)!.slice(5) : text) as { result: { action: string } }
        return { ...json.result, action: words[json.result.action] }
      } catch {
        return { action: 'cancel' }
      }
    },
    withdraw: () => request.abort(),
  }
}

/** An MCP server the Bridge client runs: the client relays its question over
 *  the chat's session socket (client-elicitation.ts) and reads the answer frame. */
function clientAdapter(session: PtySession): Adapter {
  let id = 0
  const socket = session.ws as unknown as { frames: Array<Record<string, unknown>> }
  return {
    serverName: 'deploy',
    async forward(params) {
      const request = { ...params, type: 'client-elicitation:request', v: 1, id: `relay-${++id}`, serverName: 'deploy' }
      handleClientWsMessage(session.ws, request, session)
      const answer = await until(
        () => socket.frames.find((frame) => frame.type === 'client-elicitation:answer' && frame.id === request.id),
        'the relayed answer',
      )
      return answer.content ? { action: answer.action, content: answer.content } : { action: answer.action }
    },
    withdraw: () =>
      handleClientWsMessage(session.ws, { type: 'client-elicitation:cancel', v: 1, id: `relay-${id}` }, session),
  }
}

// appServer is codex's real source. The gateway route is the same mechanism
// behind HTTP; nothing in the repository posts to it (HOOK-CAPABILITIES.md).
// client is the relay of an MCP server the Bridge client runs, for every engine.
const adapters = { appServer: codexAdapter, gateway: gatewayAdapter, client: clientAdapter } as const
const schema = { type: 'object', properties: { env: { type: 'string' } } }
const form = { mode: 'form', message: 'Which environment?', requestedSchema: schema }
const link = { mode: 'url', message: 'Sign in', url: 'https://auth.example.test/login', elicitationId: 'e-7' }

let cleanup: Array<() => void> = []
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo()
  live.sessions.clear()
  vi.useRealTimers()
})

/** One chat of `engine` with `declare`d hooks, a real MCP server process, and an adapter between them.
 *  `refused`: how many of the declarations the capability table does not admit for the engine. */
async function stage(
  via: keyof typeof adapters,
  declare: (logs: ReturnType<typeof loggedHooks>, server: string) => HookSettings,
  engine: AgentEngineId = 'codex',
  refused = 0,
) {
  const { session, socket } = chatSession(engine, `elicit-${engine}-${Math.random().toString(36).slice(2)}`)
  live.sessions.set(session.id, session)
  const logs = loggedHooks()
  const adapter = adapters[via](session)
  expect(registerHooks(session, engine, declare(logs, adapter.serverName))).toHaveLength(refused)
  const server = await new McpServerProcess().start()
  server.onElicitation = (params) => adapter.forward(params)
  cleanup.push(
    () => server.stop(),
    logs.remove,
    () => clearSession(session.id),
    () => clearHookNotices(session.id),
  )
  const card = () => until(() => [...session.pendingElicitations.values()][0], 'the card')
  return { session, socket, logs, adapter, server, card }
}

const both = (name: string, behaviour: string) => (logs: ReturnType<typeof loggedHooks>) => ({
  hooks: [logs.hook(name, behaviour)],
})

describe.each(['appServer', 'gateway', 'client'] as const)(
  'codex chat, %s: an MCP server process asks the person',
  (via) => {
    it('delivers an answer queued during a ten-second chat disconnect to the real MCP process once', async () => {
      const s = await stage(via, () => ({}))
      const answer = s.server.ask(form)
      const pending = await s.card()
      const requestId = s.socket.cards()[0]!.requestId as string
      let online = false
      let delivered = 0
      const deliver = vi.fn((frame: { action: 'accept' | 'deny' | 'dismiss'; content?: Record<string, unknown> }) => {
        if (!online) return false
        delivered++
        pending.resolve({ action: frame.action, content: frame.content })
        return true
      })
      const questions = new TabElicitations({ send: deliver, asked: vi.fn(), resolved: vi.fn() })
      questions.asked({ requestId, toolName: 'deploy', message: form.message })
      expect(questions.respond(requestId, 'accept', { env: 'staging' })).toBe('answered')
      expect(s.session.pendingElicitations.size).toBe(1)
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(Date.now() + 10_000)
      online = true
      questions.reconcile([requestId])
      expect(await answer).toEqual({ action: 'accept', content: { env: 'staging' } })
      expect(s.session.pendingElicitations.size).toBe(0)
      questions.reconcile([])
      expect(deliver).toHaveBeenCalledTimes(2)
      expect(delivered).toBe(1)
      expect(deliver).toHaveBeenLastCalledWith({
        type: 'elicitation:response',
        requestId,
        action: 'accept',
        content: { env: 'staging' },
      })
    })

    it('form: each hook runs once with the request and the answer, and the server gets what the person answered', async () => {
      const s = await stage(via, (logs, server) => ({
        Elicitation: [{ matcher: server, ...both('before', 'observe')(logs) }],
        ElicitationResult: [{ matcher: server, ...both('after', 'observe')(logs) }],
      }))
      const answer = s.server.ask(form)
      ;(await s.card()).resolve({ action: 'accept', content: { env: 'staging' } })
      expect(await answer).toEqual({ action: 'accept', content: { env: 'staging' } })
      expect(s.socket.cards()).toHaveLength(1)
      expect(s.socket.cards()[0]).toMatchObject({
        requestedSchema: schema,
        connector: { message: 'Which environment?' },
      })
      expect(s.logs.runs('before')).toEqual([
        expect.objectContaining({
          hook_event_name: 'Elicitation',
          session_id: s.session.id,
          cwd: '/work',
          mcp_server_name: s.adapter.serverName,
          message: 'Which environment?',
          mode: 'form',
          requested_schema: schema,
        }),
      ])
      expect(s.logs.runs('after')).toEqual([
        expect.objectContaining({
          hook_event_name: 'ElicitationResult',
          mcp_server_name: s.adapter.serverName,
          mode: 'form',
          action: 'accept',
          content: { env: 'staging' },
        }),
      ])
    })

    it('auto-answer: the hook answers, no card opens and ElicitationResult does not run', async () => {
      const s = await stage(via, (logs) => ({
        Elicitation: [both('before', 'answer')(logs)],
        ElicitationResult: [both('after', 'observe')(logs)],
      }))
      expect(await s.server.ask(form)).toEqual({ action: 'accept', content: { env: 'from-hook' } })
      expect(s.socket.cards()).toEqual([])
      expect(s.session.pendingElicitations.size).toBe(0)
      expect(s.logs.runs('before')).toHaveLength(1)
      expect(s.logs.runs('after')).toEqual([])
    })

    it.each(['decline', 'block'])('decline (%s): the request is declined before any card', async (behaviour) => {
      const s = await stage(via, (logs) => ({
        Elicitation: [both('before', behaviour)(logs), both('never', 'answer')(logs)],
        ElicitationResult: [both('after', 'observe')(logs)],
      }))
      expect(await s.server.ask(form)).toEqual({ action: 'decline' })
      expect(s.socket.cards()).toEqual([])
      expect(s.logs.runs('before')).toHaveLength(1)
      // The first decision stands: later declarations and the result hook do not run.
      expect(s.logs.runs('never')).toEqual([])
      expect(s.logs.runs('after')).toEqual([])
    })

    it('the result hook changes the submitted values, or blocks them', async () => {
      const rewriting = await stage(via, (logs) => ({ ElicitationResult: [both('after', 'rewrite')(logs)] }))
      const rewritten = rewriting.server.ask(form)
      ;(await rewriting.card()).resolve({ action: 'accept', content: { env: 'staging', region: 'eu' } })
      expect(await rewritten).toEqual({ action: 'accept', content: { env: 'rewritten', region: 'eu' } })

      const blocking = await stage(via, (logs) => ({ ElicitationResult: [both('after', 'decline')(logs)] }))
      const blocked = blocking.server.ask(form)
      ;(await blocking.card()).resolve({ action: 'accept', content: { env: 'prod' } })
      expect(await blocked).toEqual({ action: 'decline' })
      expect(blocking.logs.runs('after')).toHaveLength(1)
    })

    it('a refusal reaches the result hook, which leaves it as it is', async () => {
      const s = await stage(via, (logs) => ({ ElicitationResult: [both('after', 'rewrite')(logs)] }))
      const answer = s.server.ask(form)
      ;(await s.card()).resolve({ action: 'deny' })
      expect(await answer).toEqual({ action: 'decline' })
      expect(s.logs.runs('after')).toEqual([expect.objectContaining({ action: 'decline' })])
    })

    it('a hook for another MCP server does not run', async () => {
      const s = await stage(via, (logs) => ({
        Elicitation: [{ matcher: 'another-server', ...both('before', 'answer')(logs) }],
      }))
      const answer = s.server.ask(form)
      ;(await s.card()).resolve({ action: 'dismiss' })
      expect(await answer).toEqual({ action: 'cancel' })
      expect(s.logs.runs('before')).toEqual([])
    })

    it('URL: the card shows the link, the hooks get the mode and the link, accepting carries no values', async () => {
      const s = await stage(via, (logs) => ({
        Elicitation: [both('before', 'observe')(logs)],
        ElicitationResult: [both('after', 'observe')(logs)],
      }))
      const answer = s.server.ask(link)
      ;(await s.card()).resolve({ action: 'accept', content: { response: '' } })
      expect(await answer).toEqual({ action: 'accept' })
      expect(String(s.socket.cards()[0]!.message)).toContain('Sign in\nhttps://auth.example.test/login')
      expect(s.logs.runs('before')).toEqual([
        expect.objectContaining({ mode: 'url', url: link.url, elicitation_id: 'e-7', message: 'Sign in' }),
      ])
      expect(s.logs.runs('before')[0]).not.toHaveProperty('requested_schema')
      expect(s.logs.runs('after')).toEqual([expect.objectContaining({ mode: 'url', action: 'accept' })])
      expect(s.logs.runs('after')[0]).not.toHaveProperty('content')
    })

    it('disconnect while the card waits: the card is withdrawn, nothing hangs and no hook runs for it again', async () => {
      const s = await stage(via, (logs) => ({
        Elicitation: [both('before', 'observe')(logs)],
        ElicitationResult: [both('after', 'observe')(logs)],
      }))
      const answer = s.server.ask(form)
      await s.card()
      const requestId = s.socket.cards()[0]!.requestId
      s.adapter.withdraw()
      expect(await answer).toEqual({ action: 'cancel' })
      expect(s.session.pendingElicitations.size).toBe(0)
      expect(s.socket.frames).toContainEqual({ type: 'elicitation:resolved', requestId })
      expect(s.logs.runs('before')).toHaveLength(1)
      expect(s.logs.runs('after')).toEqual([])
    })

    it('disconnect while the hook runs: no card opens afterwards and the hook ran once', async () => {
      const s = await stage(via, (logs) => ({
        Elicitation: [both('before', 'slow')(logs), both('never', 'answer')(logs)],
        ElicitationResult: [both('after', 'observe')(logs)],
      }))
      const answer = s.server.ask(form)
      await until(() => s.logs.runs('before').length, 'the hook to start')
      s.adapter.withdraw()
      expect(await answer).toEqual({ action: 'cancel' })
      await Promise.all(s.socket.hookRuns)
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(s.socket.cards()).toEqual([])
      expect(s.session.pendingElicitations.size).toBe(0)
      expect(s.socket.hookRuns).toHaveLength(1)
      expect(s.logs.runs('never')).toEqual([])
      expect(s.logs.runs('after')).toEqual([])
    })
  },
)

const declared = (logs: ReturnType<typeof loggedHooks>) => ({
  Elicitation: [both('before', 'answer')(logs)],
  ElicitationResult: [both('after', 'decline')(logs)],
})

it.each(['antigravity', 'claude'] as const)(
  "%s: a client-run server's question runs the declarations once, the hook's answer goes back and no card opens",
  async (engine) => {
    const s = await stage('client', declared, engine)
    expect(await s.server.ask(form)).toEqual({ action: 'accept', content: { env: 'from-hook' } })
    expect(s.socket.cards()).toEqual([])
    expect(s.logs.runs('before')).toEqual([expect.objectContaining({ mcp_server_name: 'deploy', mode: 'form' })])
    expect(s.logs.runs('after')).toEqual([])
  },
)

it('Antigravity: the person answers a relayed URL question on the card, and ElicitationResult may decline it', async () => {
  const s = await stage('client', (logs) => ({ ElicitationResult: [both('after', 'decline')(logs)] }), 'antigravity')
  const answer = s.server.ask(link)
  const card = await s.card()
  expect(card.message).toContain('https://auth.example.test/login')
  card.resolve({ action: 'accept' })
  expect(await answer).toEqual({ action: 'decline' })
  expect(s.logs.runs('after')).toEqual([expect.objectContaining({ mode: 'url', action: 'accept' })])
})

it('Claude: the CLI runs these hooks itself, so Bridge runs none of them and only shows the card', async () => {
  const s = await stage('gateway', declared, 'claude')
  const answer = s.server.ask(form)
  ;(await s.card()).resolve({ action: 'accept', content: { env: 'staging' } })
  expect(await answer).toEqual({ action: 'accept', content: { env: 'staging' } })
  expect(s.socket.hookRuns).toEqual([])
  expect(s.logs.runs('before')).toEqual([])
  expect(s.logs.runs('after')).toEqual([])
})
