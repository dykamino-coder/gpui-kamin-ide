import type { StartFrameFields } from './start.js'
import type { AgentEngine } from './engine-description.js'
import type { ChatPermissionPolicy } from './permission-policy.js'

/** Renderer delivery supplied by either host application. */
export interface WindowPort {
  isDestroyed(): boolean
  webContents: { send(channel: string, ...args: unknown[]): void }
}
export type PolicyMessage =
  | { type: 'session:change-claude-permission-mode'; sessionId: string; mode: string }
  | { type: 'session:codex-collaboration'; sessionId: string; mode: 'default' | 'plan' }
  | { type: 'session:workspace-permission'; sessionId: string; mode: ChatPermissionPolicy }
  | { type: 'session:change-effort'; effort: string }
  | { type: 'session:change-model'; model: string; basePrompt?: string }
  | {
      type: 'session:switch-engine'
      engine: AgentEngine
      model: string
      basePrompt?: string
      shownTurn?: unknown
      /** This client keeps the chat it shows across the switch (session:restarted.historyKept). */
      keepHistory?: true
    }
  | { type: 'session:update-base-prompt'; basePrompt: string }
  | { type: 'codex:models' }
  | { type: 'engine:models'; engine: AgentEngine; preferences?: true }
  | { type: 'agent:set-default-engine'; engine: AgentEngine }
export interface TabPort {
  send(msg: PolicyMessage): boolean
  sessionId(): string | undefined
  engine(): AgentEngine
  window(): WindowPort
  tabId(): string
  publishState(): void
}
export interface StartFields { startFields(): StartFrameFields }
