import { vi } from 'vitest'

// The connection of a chat to its server, and the sync of a user's files: a
// test that imports this opens no socket.

const connections = vi.hoisted(() => ({
  /** `connect` leaves the chat connecting; else it stays disconnected. */
  connecting: false,
  /** The console of the chats takes text; else it is a log. */
  takesText: true,
}))
export { connections }

vi.mock('@kamin/bridge-host/main/ws/kaminide-tab', () => ({
  ConnectionManager: class {
    status = 'disconnected'
    constructor(private config: { engine?: string }) {}
    connect = vi.fn(() => { if (connections.connecting) this.status = 'connecting' })
    disconnect = vi.fn()
    dispose = vi.fn()
    setRendererMuted = vi.fn()
    getState = () => ({ status: this.status, authority: 'synthetic', revision: 1 })
    getExtendedState = () => ({ status: this.status })
    getWorkspacePermission = () => 'bypassPermissions' as const
    getPermissionSelection = () => undefined
    getEngine = () => this.config.engine ?? 'claude'
    consoleTakesText = () => connections.takesText
    replayJsonlToRenderer = vi.fn()
    replayFromMirror = vi.fn(async () => 0)
  },
}))
vi.mock('@kamin/bridge-host/main/sync/sync-client', () => ({ syncUserData: vi.fn(), syncProjectData: vi.fn(), resetSyncTimers: vi.fn() }))
