import { afterEach, describe, expect, it, vi } from 'vitest'

// A model or engine pick in a chat with no socket (a restored, dormant chat
// waking up; a reconnect) used to be dropped, while an engine pick changed the
// tab's own engine anyway. The pick now waits for the session and is sent once.

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('../mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('../mcp/executor', () => ({ executeTool: vi.fn() }))

import { ConnectionManager } from './connection-manager'
import type { ConnectionConfig } from '../../shared/types'
import type { BrowserWindow } from '@kaminide/host-compat'

const managers: ConnectionManager[] = []

function manager(config: Partial<ConnectionConfig>) {
  const window = { webContents: { send: vi.fn() } }
  const m = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic', ...config } as ConnectionConfig,
    window as unknown as BrowserWindow,
    'tab',
    '00000000-0000-4000-8000-000000000001',
  )
  managers.push(m)
  const frames: Array<Record<string, unknown>> = []
  const socket = {
    readyState: 1,
    bufferedAmount: 0,
    send: (frame: string) => frames.push(JSON.parse(frame)),
    removeAllListeners: vi.fn(),
    on: vi.fn(),
    close: vi.fn(),
    terminate: vi.fn(),
  }
  const internal = m as any
  return { m, internal, frames, socket }
}

afterEach(() => {
  for (const m of managers.splice(0)) m.disconnect({ endSession: true })
})

describe('a model pick made while the chat has no socket', () => {
  it('changes nothing alone and is sent once the session is back', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    m.changeModel('gpt-6.2-sol', 'codex', 'turn-1')
    // Nothing was sent, and the tab still runs its engine.
    expect(frames).toEqual([])
    expect(m.getEngine()).toBe('claude')
    expect(internal.config.engine).toBe('claude')

    internal.ws = socket
    internal.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:switch-engine')).toEqual([
      { type: 'session:switch-engine', engine: 'codex', model: 'gpt-6.2-sol', shownTurn: 'turn-1' },
    ])
    // Once: a later reconnect does not repeat it.
    internal.dispatchMessage({ type: 'session:created', sessionId: 's2', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:switch-engine')).toHaveLength(1)
  })

  it('keeps only the last pick, on the same engine too', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    m.changeModel('claude-sonnet-5-5')
    m.changeModel('claude-haiku-5-5')
    internal.ws = socket
    internal.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'session:change-model').map((f) => f.model)).toEqual(['claude-haiku-5-5'])
  })

  it('says whether the model list could be asked for', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    expect(m.requestEngineModels('codex')).toBe(false)
    internal.ws = socket
    expect(m.requestEngineModels('codex', true)).toBe(true)
    expect(frames).toEqual([{ type: 'engine:models', engine: 'codex', preferences: true }])
  })

  it('asks for a held model list once the session is back', () => {
    const { m, internal, frames, socket } = manager({ engine: 'claude' })
    expect(m.requestEngineModels('codex', false, true)).toBe(false)
    expect(m.requestEngineModels('codex', true, true)).toBe(false)
    expect(m.requestEngineModels('antigravity')).toBe(false)
    internal.ws = socket
    internal.dispatchMessage({ type: 'session:created', sessionId: 's1', model: 'claude-opus-5-5', engine: 'claude' })
    expect(frames.filter((f) => f.type === 'engine:models')).toEqual([
      { type: 'engine:models', engine: 'codex', preferences: true },
    ])
  })
})
