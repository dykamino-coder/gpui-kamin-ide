// The chat a person disconnected, in a program that has started again: the client's tab reads it from the
// server and shows what a connected one would, and the chat stays closed (packages/client/host/stored-history.ts).
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { SessionTab, TabHooks, type SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import { Client, text } from '../../../test-support/session-client'
import { createChat, port, say } from './session-enabled-engines.test-support'
import { TURN_INTERRUPTED } from './restart-notice'
import { sessionWork } from './session-work'

const TURNS = { claude: '/fake-stream 400 100', codex: '/fake-hang', antigravity: 'slow' }
const running = async () => [...(await import('./session-registry')).sessions.values()]
const todos = { historyChanged: () => {}, restoreMirror: () => {}, nextSession: () => todos }
const ports = {
  socket: nodeSocketFactory(WebSocket as never),
  generation: 0,
  permissionRules: () => ({}),
  todos: () => todos,
  commands: () => ({ dispose: () => {}, reset: () => {} }),
  shells: { disposeAll: () => {} },
  journal: () => ({ id: async () => 'journal', pending: async () => [] }),
} as unknown as SessionTabPorts<never>

const tabs: SessionTab<never>[] = []
afterEach(() => {
  for (const tab of tabs.splice(0)) tab.dispose()
})

/** The tab of a disconnected chat in a program that has just started, and what its page is told. */
function restarted(conversationId: string, server = `http://127.0.0.1:${port}`) {
  const page: [string, ...unknown[]][] = []
  const view = { isDestroyed: () => false, webContents: { send: (...event: [string]) => void page.push(event) } }
  const hooks = new TabHooks<SessionTab<never>>()
  hooks.staysDisconnected = () => true
  const config = { serverUrl: server, token: 'tok-a', cwd: '/work/project' }
  const tab = new SessionTab<never>(
    config as never,
    view as never,
    'tab',
    ports,
    conversationId,
    undefined,
    undefined,
    hooks,
  )
  tabs.push(tab)
  /** The page asks for the chat, as it does on its load. */
  const open = async () => {
    const painted = await tab.replayFromMirror()
    tab.replayJsonlToRenderer({ mirrorPainted: painted > 0 })
  }
  const rows = () =>
    page
      .filter(([channel]) => channel === 'jsonl-entries')
      .flatMap(([, , entries]) => entries as Parameters<typeof text>[0][])
      .filter((e) => e.type === 'user' || e.type === 'assistant' || e.subtype === TURN_INTERRUPTED)
      .map((e) => (e.subtype ? `${e.subtype}: ${e.content}` : `${e.type}: ${text(e)}`))
  return { tab, page, open, rows }
}

it.each(Object.entries(TURNS))(
  '%s: shows the questions, the interrupted answer and why it stopped, at once and without a session',
  async (engine, turn) => {
    const client = await Client.open(port)
    await createChat(client, { engine })
    await say(client, '/fake-note harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 20_000)
    const [session] = await running()
    await vi.waitFor(() => expect(sessionWork(session!)).toBeNull(), 20_000)
    await say(client, turn, 'turn')
    await vi.waitFor(() => expect(sessionWork(session!)).toBe('turn'), 20_000)
    const conversationId = (session!.conversation?.id ?? session!.cliConversationId)!
    client.send({ type: 'session:end', handoff: true })
    await client.next((f) => f.type === 'session:closed', 20_000)
    client.ws.close()

    const chat = restarted(conversationId)
    await chat.open()
    await vi.waitFor(() => expect(chat.rows().length).toBeGreaterThan(0))
    const opened = await Client.open(port)
    opened.send({ type: 'session:resume', token: 'tok-a', cwd: '/work/project', conversationId, startAsleep: true })
    await opened.next((f) => f.type === 'jsonl:status' && !!f.replayComplete, 20_000)
    const connected = opened
      .entries()
      .filter((e) => e.type === 'user' || e.type === 'assistant' || e.subtype === TURN_INTERRUPTED)
      .map((e) => (e.subtype ? `${e.subtype}: ${e.content}` : `${e.type}: ${text(e)}`))
    expect(chat.rows()).toEqual(connected)
    expect(chat.rows().join('\n')).toContain('chat was closed')
    expect(await running()).toEqual([])
    expect(chat.tab.getState().status).toBe('disconnected')
    opened.ws.close()
  },
  90_000,
)
