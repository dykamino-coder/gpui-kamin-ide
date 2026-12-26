import type { AgentEngine } from './engine-description.js'
import type { ChatPermissionPolicy } from './permission-policy.js'
export interface ConnectionConfig {
  serverUrl: string
  token: string
  /** Caller-minted id of the tab to create (tab:create only). */
  tabId?: string
  cwd?: string
  whisperUrl?: string
  whisperToken?: string
  whisperModel?: string
  /** Engine of a NEW chat in this tab (absent → Claude). */
  engine?: AgentEngine | undefined
  effort?: string | undefined
  /** Model the new chat should start on (a GPT id for a codex chat). */
  model?: string
}
export type WorkspacePermissionMode = ChatPermissionPolicy
export interface PermissionState {
  claudePermissions?: {
    available: string[]
    selected?: string | undefined
    requested?: string | undefined
    reason?: string | undefined
  }
  codexCollaboration?: import('./collaboration.js').CollaborationState
}
