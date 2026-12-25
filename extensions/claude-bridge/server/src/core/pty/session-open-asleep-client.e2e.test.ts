// The real client opens a real sleeping chat: what it sends by itself after
// session:created (its permission mode, say) must not start an engine.
import './session-switch-fixture.test-support'
import { SessionTab, type SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client } from '../../../test-support/session-client'
import { createChat, port, say, state } from './session-codex-fixture.test-support'

// The administrator enabled Antigravity (it is off by default): without this its
// rows below would run Claude.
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
/** A host without tools, shells or notices: only what the tab itself sends. */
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
afterEach(() => tab?.dispose())
const sessions = async () => (await import('./session-core')).getAllSessions()

/** A client tab on this server and everything it told its page. */
function openTab(engine: string, model?: string, conversationId?: string) {
  const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'tok-a', cwd: '/work/project', engine, model }
  const page: unknown[][] = []
  const view = { isDestroyed: () => false, webContents: { send: (...event: unknown[]) => void page.push(event) } }
  const opened = new SessionTab<never>(config as never, view as never, 'tab', ports, conversationId)
  opened.openToRead = conversationId !== undefined
  opened.connect()
  tab = opened
  const told = (text: string) => page.some((event) => JSON.stringify(event).includes(text))
  return { tab: opened, told, authenticated: () => opened.getExtendedState().status === 'authenticated' }
}
/** The engine took its first prompt. Its start is as slow as the machine is busy:
 *  the time an answer may take counts from here. */
const started = () =>
  vi.waitFor(
    async () => {
      const [session] = await sessions()
      const { getSessionInputSnapshot } = await import('./session-input-coordinator')
      expect(session).toBeDefined()
      if (session!.engine === 'codex') return // no terminal prompt to wait for
      const { promptObserved, activeKind } = getSessionInputSnapshot(session!)
      expect({ promptObserved, starting: activeKind === 'preparation' }).toEqual({
        promptObserved: true,
        starting: false,
      })
    },
    { timeout: 60_000, interval: 50 },
  )
const answered = (opened: SessionTab<never>, word: string) =>
  vi.waitFor(
    () =>
      expect(
        opened
          .getChatEntries()
          .filter((entry) => entry.type === 'assistant')
          .map((entry) => JSON.stringify(entry.message))
          .join(),
      ).toContain(word),
    { timeout: 20_000, interval: 50 },
  )
async function ask(opened: SessionTab<never>, word: string) {
  expect(opened.submitText(`/fake-note ${word}`, word)).toBe(true)
  await started()
  await answered(opened, word)
}

it.each([
  ['claude', 'permission change'],
  ['codex', 'permission change'],
  ['antigravity', 'permission change'],
  ['codex', 'manual reconnect'],
])(
  'the client opens a sleeping %s chat without an engine, and a %s starts it',
  async (engine, act) => {
    const client = await Client.open(port)
    expect(await createChat(client, { engine })).toMatchObject({ engine })
    await started()
    await say(client, 'remember the harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 20_000)
    const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
    await endTestSessions()
    client.close()

    const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'tok-a', cwd: '/work/project', engine }
    const view = { isDestroyed: () => false, webContents: { send: () => {} } }
    tab = new SessionTab<never>(config as never, view as never, 'tab', ports, conversationId)
    const sent = vi.spyOn(WebSocket.prototype, 'send')
    tab.openToRead = true
    tab.connect()
    await vi.waitFor(() => expect(tab!.getExtendedState().status).toBe('authenticated'), 20_000)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(sent.mock.calls.join()).toContain('session:workspace-permission')
    sent.mockRestore()
    expect(await sessions()).toHaveLength(0)

    if (act === 'permission change') tab.setPermissionMode('readOnly')
    else tab.reconnect()
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(1), 30_000)
  },
  90_000,
)

// A model change (and a turn a restart cut) leaves a Bridge file beside the
// transcript. The chat went on from that file: the engine never took input and
// the first message came back after 30 s.
it.each([
  ['claude', 'sonnet', 'opus'],
  ['codex', 'gpt-fake', 'gpt-fake-mini'],
  ['antigravity', 'gemini-4-neon-low', 'gemini-4-carbon-low'],
])(
  'a sleeping %s chat whose model was changed takes its first message after a server restart',
  async (engine, first, second) => {
    const before = openTab(engine, first)
    await vi.waitFor(() => expect(before.authenticated()).toBe(true), 20_000)
    await ask(before.tab, 'harbour')
    before.tab.changeModel(second)
    await vi.waitFor(() => expect(before.told(second)).toBe(true), 20_000)
    await ask(before.tab, 'lighthouse')
    const conversationId = before.tab.getConversationId()!
    before.tab.dispose()
    await endTestSessions()

    const after = openTab(engine, undefined, conversationId)
    await vi.waitFor(() => expect(after.authenticated()).toBe(true), 20_000)
    await answered(after.tab, 'lighthouse')
    expect(await sessions()).toHaveLength(0)
    await ask(after.tab, 'beacon')
    expect(after.told('could not wake')).toBe(false)
    expect(after.tab.getEngine()).toBe(engine)
    expect(after.tab.getConversationId()).toBe(conversationId)
    expect(await sessions()).toHaveLength(1)
  },
  120_000,
)
