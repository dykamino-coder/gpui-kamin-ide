// The real client opens a real sleeping chat: what it sends by itself after
// session:created (its permission mode, say) must not start an engine.
import './session-switch-fixture.test-support'
import { SessionTab, type SessionTabPorts } from '@kamin/bridge-client/host'
import { nodeSocketFactory } from '@kamin/bridge-client/node'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { endTestSessions } from '../../../test-support/end-sessions'
import { Client } from '../../../test-support/session-client'
import { createChat, port, say } from './session-codex-fixture.test-support'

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
} as unknown as SessionTabPorts<never>

let tab: SessionTab<never> | undefined
afterEach(() => tab?.dispose())
const sessions = async () => (await import('./session-core')).getAllSessions()

it.each([
  ['claude', 'permission change'],
  ['codex', 'permission change'],
  ['antigravity', 'permission change'],
  ['codex', 'manual reconnect'],
])(
  'the client opens a sleeping %s chat without an engine, and a %s starts it',
  async (engine, act) => {
    const client = await Client.open(port)
    await createChat(client, { engine })
    await say(client, 'remember the harbour', 'first')
    await client.entry((e) => e.type === 'assistant', 20_000)
    const { conversationId } = await client.next((f) => f.type === 'session:conversation-id')
    await endTestSessions()
    client.close()

    const config = { serverUrl: `http://127.0.0.1:${port}`, token: 'tok-a', cwd: '/work/project', engine }
    const view = { isDestroyed: () => false, webContents: { send: () => {} } }
    tab = new SessionTab<never>(config as never, view as never, 'tab', ports, conversationId)
    const sent = vi.spyOn(tab, 'sendRaw')
    tab.openToRead = true
    tab.connect()
    await vi.waitFor(() => expect(tab!.getExtendedState().status).toBe('authenticated'), 20_000)
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect(sent.mock.calls.map(([frame]) => frame.type)).toContain('session:workspace-permission')
    expect(await sessions()).toHaveLength(0)

    if (act === 'permission change') tab.setPermissionMode('readOnly')
    else tab.reconnect()
    await vi.waitFor(async () => expect(await sessions()).toHaveLength(1), 30_000)
  },
  90_000,
)
