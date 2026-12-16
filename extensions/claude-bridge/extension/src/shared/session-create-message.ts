import type { ChatPermissionPolicy } from '../../../server/src/shared/permission-policy'
import type { AgentEngine } from './types'

export type SessionCreateMessage = {
  type: 'session:create'
  workspacePermission?: ChatPermissionPolicy
  hookSyncFailed?: boolean
  codexHookProtocol?: 1
  token: string
  cwd?: string
  cols?: number
  rows?: number
  protocolVersion?: number
  engine?: AgentEngine
  /** The session this tab had before its socket dropped; see the server's
   *  WsMsgSessionCreate. Older servers ignore it. */
  previousSessionId?: string
}
