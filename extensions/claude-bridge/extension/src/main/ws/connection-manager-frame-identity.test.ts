import { expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('@kamin/bridge-host/main/mcp/tools/shell-prewarm', () => ({ prewarmShellTools: vi.fn() }))

it.each(['session:activity', 'streaming:entry', 'streaming:delta', 'streaming:status', 'session:model-changed'])(
  'diagnoses rejected %s identities without exposing the frame payload', type => {
    const { internal } = manager({})
    internal.session.connection.state = { status: 'authenticated', sessionId: 'live' }
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      internal.session.dispatchMessage({ type, sessionId: 'foreign', privateContent: 'private-frame' })
      internal.session.dispatchMessage({ type })
      expect(warning).toHaveBeenCalledTimes(2)
      expect(JSON.stringify(warning.mock.calls)).toContain(type)
      expect(JSON.stringify(warning.mock.calls)).not.toContain('private-frame')
    } finally { warning.mockRestore() }
  },
)
