import { expect, it, vi } from 'vitest'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
import { manager } from './connection-test-manager'

it('takes a chat for asleep only when an activity report says so', () => {
  const { internal } = manager({ engine: 'claude' })
  const sessionId = 'chat'
  const report = (data: object) => internal.session.dispatchMessage({ type: 'session:activity', sessionId, ...data })
  internal.session.dispatchMessage({ type: 'session:created', sessionId, engine: 'claude' })
  report({ hookDriven: true, isWorking: false })
  expect(internal.session.hibernating).toBe(false)
  report({ hibernation: 'asleep' })
  expect(internal.session.hibernating).toBe(true)
  // A report about something else changes nothing here.
  report({ hookDriven: true, isWorking: false })
  expect(internal.session.hibernating).toBe(true)
  report({ hibernation: 'awake' })
  expect(internal.session.hibernating).toBe(false)
})
