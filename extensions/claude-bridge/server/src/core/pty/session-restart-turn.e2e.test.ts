// The server stops while a chat off screen is in a turn. Its process outlives
// its sessions by seconds; the client that reconnects meanwhile must not take
// the cut turn for a finished one, or the chat stays asleep after the restart.
import { SessionTab, type SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { port } from './session-enabled-engines.test-support'
import { publishSubmission } from './submission-receipts'
import { setServerClosing } from '../server/closing'
import { stopAcceptingClients } from '../server/ws'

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
  expect(chat.getEngine()).toBe(engine)
  expect((await core()).getAllSessions()[0]?.engine).toBe(engine)
  const last = (event: string, of: (data: object) => boolean) =>
    page.findLast(([name, , data]) => name === event && of(data as object))?.[2]
  const working = () => last('session:activity', (data) => 'isWorking' in data)
  chat.submitText('/fake-note harbour', 'first')
  await vi.waitFor(() => expect(chat.getChatEntries().some((entry) => entry.type === 'assistant')).toBe(true), 20_000)
  await vi.waitFor(() => expect(working()).toMatchObject({ isWorking: false }), 20_000)
  chat.submitText(turn, 'turn')
  await vi.waitFor(() => expect(working()).toMatchObject({ isWorking: true }), 20_000)
  const row = (id: string) => last('session:submission', (data) => (data as Row).id === id) as Row | undefined
  return { chat, row, working, leftAsleep: chat.tabHooks.onNotRunning }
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
    const { chat, working, leftAsleep } = await chatInTurn(engine, turn)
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
    chat.setRendererMuted(false)
    await vi.waitFor(() => expect(chat.getExtendedState().status).toBe('authenticated'), 20_000)
    expect(getAllSessions()[0]?.engine).toBe(engine)
    await vi.waitFor(() => expect(working()).toMatchObject({ isWorking: false }), 20_000)
    chat.submitText('/fake-note lighthouse', 'after-restart')
    await vi.waitFor(() => {
      const answers = chat.getChatEntries().filter((entry) => entry.type === 'assistant')
      expect(answers.some((entry) => JSON.stringify(entry.message).includes('harbour'))).toBe(true)
      expect(answers.filter((entry) => JSON.stringify(entry.message).includes('lighthouse'))).toHaveLength(1)
      expect(working()).toMatchObject({ isWorking: false })
    }, 30_000)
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
