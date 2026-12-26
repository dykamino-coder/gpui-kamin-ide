import type { ChatPermissionPolicy } from '@kamin/bridge-contracts/permission-policy'
import type { CodexHost } from './codex-host'
import type { CollaborationMode } from './collaboration-modes'
import type { TomlTable } from './config-toml'
import type { AskChat } from './codex-elicitation'
import type { AskForApproval, SandboxMode } from './protocol'

export interface CodexSessionOptions {
  host: CodexHost
  id?: string
  cwd: string
  model?: string
  effort?: string
  /** Resume this thread (rollout in the same CODEX_HOME) instead of starting one. */
  resumeThreadId?: string
  /** Thread-scoped config, e.g. bridgeMcpThreadConfig(); re-sent on resume. */
  threadConfig?: TomlTable
  developerInstructions?: string
  collaborationMode?: CollaborationMode
  availableModes?: CollaborationMode[]
  approvalPolicy?: AskForApproval
  sandbox?: SandboxMode
  workspacePermission?: ChatPermissionPolicy
  /** Asks the chat's question card (an MCP server's question, codex-elicitation.ts). */
  elicit?: AskChat
}
