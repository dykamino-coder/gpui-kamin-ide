// In-memory HTTP routing only: no Bridge listener or CLI process is started.
// An MCP `elicitation/create` is answered on its card and the answer is the
// result of that very request — not a placeholder followed by the answer typed
// into the chat as a new user message.
import { beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'

const mocks = vi.hoisted(() => ({ sessions: new Map<string, unknown>() }))
vi.mock('./session-manager', () => ({ getSession: (id: string) => mocks.sessions.get(id), sendMcpCall: vi.fn() }))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: () => ({ readyState: 1 }) }))
vi.mock('./session-io', () => ({ sendToClient: vi.fn(() => true) }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../hooks/bridge-lifecycle', () => ({ runObservedLifecycle: vi.fn(async () => undefined) }))

import { handleMcpRequest } from './mcp-http-handler'
import { sendToClient } from './session-io'
import { runObservedLifecycle } from '../hooks/bridge-lifecycle'
import { askPlanApproval } from './plan-approval'

const app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
const sent = () => vi.mocked(sendToClient).mock.calls.map(([, msg]) => msg as { type: string; requestId?: string })

function makeSession(id: string): PtySession {
  const session = {
    id,
    ws: {},
    mcpToken: `token-${id}`,
    mcpInitialized: true,
    mcpCallCount: 0,
    mcpLastError: null,
    mcpLog: [],
    lastActivityAt: new Date(0),
    registeredTools: [],
    registeredResources: [],
    registeredResourceTemplates: [],
    registeredPrompts: [],
    pendingElicitations: new Map(),
  } as unknown as PtySession
  mocks.sessions.set(id, session)
  return session
}

function elicit(sessionId: string, signal?: AbortSignal): Promise<Response> {
  return Promise.resolve(
    app.request(`/mcp/${sessionId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        authorization: `Bearer token-${sessionId}`,
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 7,
        method: 'elicitation/create',
        params: {
          message: 'Which port?',
          requestedSchema: { type: 'object', properties: { port: { type: 'string' } } },
        },
      }),
      signal,
    }),
  )
}

async function waitForCard(session: PtySession) {
  for (let i = 0; i < 100 && session.pendingElicitations.size === 0; i++) await new Promise((r) => setTimeout(r, 5))
  return [...session.pendingElicitations.entries()][0]!
}

/** The JSON-RPC result carried by the response, SSE or plain JSON. */
async function rpcResult(res: Response): Promise<unknown> {
  const text = await res.text()
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => line.slice(5).trim())
  const json = JSON.parse(data.length > 0 ? data.at(-1)! : text) as { result: unknown }
  return json.result
}

beforeEach(() => {
  mocks.sessions.clear()
  vi.mocked(sendToClient).mockClear()
  vi.mocked(runObservedLifecycle).mockClear()
})

it('an open card reports what the engine waits for through its Notification hook', async () => {
  const session = makeSession('s1')
  const response = elicit('s1')
  const [, card] = await waitForCard(session)
  expect(runObservedLifecycle).toHaveBeenCalledWith(session, {
    event: 'Notification',
    notificationType: 'elicitation_dialog',
    message: 'Which port?',
  })
  card.resolve({ action: 'dismiss' })
  await response
  const abort = new AbortController()
  const plan = askPlanApproval(session, 'the plan', abort.signal).catch(() => undefined)
  expect(runObservedLifecycle).toHaveBeenLastCalledWith(session, {
    event: 'Notification',
    notificationType: 'permission_prompt',
    message: 'A plan is waiting for your approval',
  })
  abort.abort()
  await plan
})

it('the request waits for its card and returns the answer keyed by the card id', async () => {
  const session = makeSession('s1')
  const response = elicit('s1')
  const [requestId, card] = await waitForCard(session)
  expect(sent()).toContainEqual(
    expect.objectContaining({ type: 'elicitation:request', requestId, message: 'Which port?' }),
  )
  card.resolve({ action: 'accept', content: { port: '8080' } })
  expect(await rpcResult(await response)).toEqual({ action: 'accept', content: { port: '8080' } })
  expect(session.pendingElicitations.size).toBe(0)
})

it('a late or repeated answer finds no request: the first answer is the only result', async () => {
  const session = makeSession('s1')
  const response = elicit('s1')
  const [, card] = await waitForCard(session)
  card.resolve({ action: 'accept', content: { port: '1' } })
  card.resolve({ action: 'accept', content: { port: '2' } })
  expect(await rpcResult(await response)).toEqual({ action: 'accept', content: { port: '1' } })
  expect(session.pendingElicitations.size).toBe(0)
})

it('a request that ends before an answer withdraws its card', async () => {
  const session = makeSession('s1')
  const abort = new AbortController()
  const response = elicit('s1', abort.signal)
  const [requestId] = await waitForCard(session)
  abort.abort()
  await response.then((res) => res.text()).catch(() => undefined)
  for (let i = 0; i < 100 && session.pendingElicitations.size > 0; i++) await new Promise((r) => setTimeout(r, 5))
  expect(session.pendingElicitations.size).toBe(0)
  expect(sent()).toContainEqual({ type: 'elicitation:resolved', requestId })
})
