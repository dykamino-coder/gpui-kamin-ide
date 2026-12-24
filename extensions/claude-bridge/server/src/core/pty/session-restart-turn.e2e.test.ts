// The server stops while a chat off screen is in a turn. Its process outlives
// its sessions by seconds; the client that reconnects meanwhile must not take
// the cut turn for a finished one, or the chat stays asleep after the restart.
import './session-switch-fixture.test-support'
import { SessionTab, type SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { port, state } from './session-codex-fixture.test-support'
import { publishSubmission } from './submission-receipts'
import { setServerClosing } from '../server/closing'
import { stopAcceptingClients } from '../server/ws'

vi.mock('../engine/engine-enablement', async (original) => ({
  ...(await original<typeof import('../engine/engine-enablement')>()),
  engineEnabled: () => true,
}))
beforeEach(() => {
  const home = path.join(state.home, 'antigravity-home')
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const token = path.join(home, '.gemini', 'antigravity-cli', 'antigravity-oauth-token')
  fs.mkdirSync(path.dirname(token), { recursive: true })
  fs.writeFileSync(token, 'fake-token')
})

const todos = { historyChanged: () => {}, restoreMirror: () => {}, nextSession: () => todos }
const ports = {
  socket: nodeSocketFactory(WebSocket as never),
  generation: 0,
  notices: { offerChoice: () => {}, closeChoice: () => {}, deliveryFailed: () => {} },
  skills: async () => [],
  helpCard: () => null,
  permissionRules: () => ({}),
  todos: () => todos,
  workingDirectory: (cwd: string) => cwd,
  commands: () => ({
    action: () => undefined,
    dispose: () => undefined,
    receiveFrame: () => undefined,
    reset: () => undefined,
  }),
  shells: { prewarm: async () => {}, snapshot: () => [], stop: () => {}, disposeAll: () => {} },
  refreshComponents: async () => {},
  journal: () => ({ id: async () => 'journal', pending: async () => [] }),
} as unknown as SessionTabPorts<never>

let tab: SessionTab<never> | undefined
afterEach(() => {
  setServerClosing(false)
  tab?.dispose()
})
const core = () => import('./session-core')

type Row = { id?: string; state?: string; retryable?: boolean; actions?: string[] }

/** A chat with one finished turn and a second one running. */
async function chatInTurn(engine: string, turn: string) {
  const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'tok-a', cwd: '/work/project', engine }
  const page: unknown[][] = []
  const view = { isDestroyed: () => false, webContents: { send: (...event: unknown[]) => void page.push(event) } }
  const chat = (tab = new SessionTab<never>(config as never, view as never, 'tab', ports))
  chat.tabHooks.onNotRunning = vi.fn()
  chat.connect()
  await vi.waitFor(() => expect(chat.getExtendedState().status).toBe('authenticated'), 20_000)
  const last = (event: string, of: (data: object) => boolean) =>
    page.findLast(([name, , data]) => name === event && of(data as object))?.[2]
  const working = () => last('session:activity', (data) => 'isWorking' in data)
  chat.submitText('/fake-note harbour', 'first')
  await vi.waitFor(() => expect(chat.getChatEntries().some((entry) => entry.type === 'assistant')).toBe(true), 20_000)
  await vi.waitFor(() => expect(working()).toMatchObject({ isWorking: false }), 20_000)
  chat.submitText(turn, 'turn')
  await vi.waitFor(() => expect(working()).toMatchObject({ isWorking: true }), 20_000)
  const row = (id: string) => last('session:submission', (data) => (data as Row).id === id) as Row | undefined
  return { chat, row, leftAsleep: chat.tabHooks.onNotRunning }
}

/** index.ts shutdown(): the sessions end, the process still closes its engines
 *  and database for seconds, then a new one listens. Returns what it started meanwhile. */
async function restartServer(refuses = true): Promise<Set<string>> {
  const { getAllSessions, shutdownAll, destroySession } = await core()
  if (refuses) stopAcceptingClients()
  await shutdownAll()
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const gone = new Set(getAllSessions().map((session) => session.id))
  setServerClosing(false)
  for (const session of getAllSessions()) {
    ;(session.ws as unknown as WebSocket).terminate()
    destroySession(session.id)
  }
  return gone
}

it.each([
  ['claude', 'refuses clients while it stops', '/fake-stream 400 100'],
  ['codex', 'refuses clients while it stops', '/fake-hang'],
  ['antigravity', 'refuses clients while it stops', 'slow'],
  ['claude', 'is older and still takes them', '/fake-stream 400 100'],
])(
  'a %s chat off screen comes back by itself after the restart that cut its turn: the server %s',
  async (engine, server, turn) => {
    const { getAllSessions } = await core()
    const { chat, leftAsleep } = await chatInTurn(engine, turn)
    chat.setRendererMuted(true)
    const refuses = server !== 'is older and still takes them'
    const gone = await restartServer(refuses)
    expect(gone.size).toBe(refuses ? 0 : 1)
    await vi.waitFor(
      () => {
        expect(leftAsleep).not.toHaveBeenCalled()
        expect(getAllSessions().filter((session) => !gone.has(session.id))).toHaveLength(1)
      },
      { timeout: 20_000, interval: 100 },
    )
  },
  90_000,
)

it('a message handed to the cut turn is sent again only when the user asks', async () => {
  const { chat, row } = await chatInTurn('codex', '/fake-hang')
  chat.submitText('/fake-note pier', 'waiting')
  await vi.waitFor(() => expect(row('waiting')?.state).toBe('queued'), 20_000)
  // What an engine that took it reports when its turn is cut (one still waiting would just come back).
  const session = (await core()).getAllSessions()[0]!
  session.agentInput!.queue!.retire()
  publishSubmission(session, {
    type: 'session:submission',
    sessionId: session.id,
    id: 'waiting',
    state: 'uncertain',
    cancelable: false,
    warning: 'Delivery could not be confirmed.',
  })
  await vi.waitFor(() => expect(row('waiting')).toMatchObject({ state: 'uncertain', actions: ['dismiss'] }), 20_000)
  await restartServer()
  await vi.waitFor(() => expect(row('waiting')).toMatchObject({ state: 'uncertain', retryable: true }), 20_000)
  expect(row('waiting')!.actions).toEqual(['push', 'cancel'])
  const told = () => JSON.stringify(chat.getChatEntries()).includes('pier')
  await new Promise((resolve) => setTimeout(resolve, 1000))
  expect(told()).toBe(false)
  chat.submissionAction('waiting', 'push')
  await vi.waitFor(() => expect(told()).toBe(true), 20_000)
}, 90_000)
