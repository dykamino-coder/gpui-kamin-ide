import { afterAll, expect, it, vi } from 'vitest'
import type { BrowserWindow } from '@kaminide/host-compat'
import { port, state, rpcCalls } from '../../server/src/core/pty/session-codex-fixture.test-support'
import { text } from '../../server/test-support/session-client'
import { initBridgeState } from '@kamin/bridge-host/main/bridge-state'
import { ConnectionManager } from '@kamin/bridge-host/main/ws/kaminide-tab'

// This acceptance test imports server code, whose lifecycle journal uses cwd.
// Move before those imports, as the server runner's setup does.
vi.hoisted(() => process.chdir(process.env.HOME!))

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

// Real client, WebSocket and server. Only the account and Codex CLI are fixtures.
initBridgeState(state.home)
vi.stubEnv('KAMIN_CACHE_DIR', state.home)
afterAll(() => vi.unstubAllEnvs())

it.each(['claude', 'codex'] as const)('respects the initial %s choice and drains a queued turn after reconnect', async engine => {
  const window = { isDestroyed: () => false, webContents: { send: vi.fn() } }
  const client = new ConnectionManager(
    { serverUrl: `ws://127.0.0.1:${port}`, token: 'tok-a', cwd: state.home, engine, effort: 'high' },
    window as unknown as BrowserWindow, 'tab',
  )
  const refused = engine === 'claude'
  const model = refused ? 'gpt-fake' : 'gpt-fake-mini'
  const effort = refused ? 'medium' : 'low'
  try {
    client.changeModel(refused ? 'opus' : model, engine)
    expect(client.changeEffort('low')).toBe(true)
    client.connect()
    if (refused) {
      await expect.poll(() => client.getExtendedState().error, { timeout: 5000 }).toContain('Claude is not signed in')
      expect(client.getEngine()).toBe('claude')
      expect(client.canSubmit()).toBe(false)
      expect(client.getConversationId()).toBeFalsy()
      // Only an explicit pick authorizes the other engine to take a turn.
      client.changeModel(model, 'codex')
    }
    await expect.poll(() => {
      const state = client.getExtendedState()
      return state.error || state.status
    }, { timeout: 5000 }).toBe('authenticated')
    expect(client.submitText('first turn', 'first')).toBe(true)
    const replies = () => client.getChatEntries().filter(entry => entry.type === 'assistant').map(text)
    await expect.poll(replies, { timeout: 10000 }).toContain(`echo: first turn [model=${model} effort=${effort}]`)
    expect(client.getEngine()).toBe('codex')
    expect(client.getLastModel()).toBe(model)
    expect(client.lastEffort).toBe(effort)
    const conversation = client.getConversationId()
    expect(conversation).toBeTruthy()
    client.disconnect()
    expect(client.changeEffort('high')).toBe(true)
    client.connect()
    expect(client.submitText('second turn', 'second')).toBe(true)
    await expect.poll(replies, { timeout: 10000 }).toContain(`echo: second turn [model=${model} effort=high]`)
    expect(client.getConversationId()).toBe(conversation)
    expect(rpcCalls('turn/start').at(-1)?.effort).toBe('high')
  } finally {
    client.disconnect({ endSession: true })
  }
}, 30000)
