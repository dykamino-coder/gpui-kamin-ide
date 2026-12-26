import type { StartFrameFields } from './start.js'
import type { AgentEngine } from './engine-description.js'
import type { ClientMessage, SessionSwitchEngineFrame } from './client-frames.js'
import type { CodexModelsRequestFrame, EngineModelsRequestFrame } from './client-frames-transfer.js'

/** Renderer delivery supplied by either host application. */
export interface WindowPort {
  isDestroyed(): boolean
  webContents: { send(channel: string, ...args: unknown[]): void }
}
/** An authenticated tab uses the same frame types as the server. It always
 * selects a specific model and never carries a selector's pre-session token. */
type TabCommand =
  | 'session:change-claude-permission-mode'
  | 'session:codex-collaboration'
  | 'session:workspace-permission'
  | 'session:change-effort'
  | 'session:change-model'
  | 'session:update-base-prompt'
  | 'agent:set-default-engine'

export type PolicyMessage =
  | Extract<ClientMessage, { type: TabCommand }>
  | (SessionSwitchEngineFrame & { model: string })
  | Omit<CodexModelsRequestFrame, 'token'>
  | (Omit<EngineModelsRequestFrame, 'token'> & { preferences?: true })

export interface TabPort {
  send(msg: PolicyMessage): boolean
  sessionId(): string | undefined
  engine(): AgentEngine
  window(): WindowPort
  tabId(): string
  publishState(): void
}
export interface StartFields { startFields(): StartFrameFields }
