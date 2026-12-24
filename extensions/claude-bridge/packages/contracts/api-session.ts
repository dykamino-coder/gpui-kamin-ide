import type { AgentPreferencesPayload, CodexAccountInfo, CodexModelsPayload, ConnectionConfig, EngineModelsPayload } from './connection-types.js'
import type { SavedSession, TreeNode } from './mcp-types.js'
import type { AgentEngine } from './engine-types.js'

export interface SessionRestarted {
  /** Absent when nothing restarted (a refused engine switch). */
  sessionId?: string
  effort?: string
  model?: string
  inPlace?: boolean
  engine?: AgentEngine
  engineSwitch?: import('./engine-switch-timing.js').EngineSwitchTiming
  engineNotice?: string
}

export interface EngineSwitchProgress {
  step: import('./engine-switch-timing.js').EngineSwitchStep
}

/** The chat's session: agent tree, resume, permission modes, effort, model and engine, team messages. */
export interface SessionApi {
  // ─── Session Tree ──────────────────────────────────
  /** null: the host has no tree yet. */
  onTreeUpdate(callback: (tree: TreeNode[] | null) => void): () => void
  onAgentSpawned(
    callback: (
      tabId: string,
      data: {
        parentSessionId: string
        childSessionId: string
        agentName: string
        description: string
      },
    ) => void,
  ): () => void
  requestTreeUpdate(): void
  onMcpLoading(callback: () => void): () => void
  onMcpReady(callback: () => void): () => void
  getMcpStatus(): Promise<boolean>
  // ─── Resume ────────────────────────────────────────
  resumeSession(config: ConnectionConfig & { conversationId: string }): Promise<string>
  getSavedSessions(): Promise<SavedSession[]>
  removeSavedSession(conversationId: string): Promise<void>
  /** No host sends it now; the page re-reads saved sessions when it does. */
  onSavedSessionsChanged?(callback: () => void): () => void
  /** The server's outcome: ok false keeps the conversation (its data was not deleted). */
  deleteSessionData(conversationId: string): Promise<{ ok: boolean; error?: string }>
  // ─── Permissions ────────────────────────────────────
  openPermissionConsole(tabId: string): void
  changeClaudePermissionMode(tabId: string, sessionId: string, mode: string): void
  changeCodexCollaboration(tabId: string, sessionId: string, mode: 'default' | 'plan'): void
  changePermissionMode(tabId: string, mode: string, sessionId?: string, workspaceOnly?: boolean): void
  // ─── Effort ────────────────────────────────────────
  changeEffort(tabId: string, effort: string): void
  /** `inPlace` — горячая смена модели: PTY не перезапускался, консоль
   *  чистить нечего. Отсутствие признака означает настоящий перезапуск. */
  onSessionRestarted(callback: (tabId: string, data: SessionRestarted) => void): () => void
  /** A running engine switch reached a step (session:engine-switch-progress). */
  onEngineSwitchProgress?(callback: (tabId: string, data: EngineSwitchProgress) => void): () => void
  // Fired when the user manually Reconnects a tab: the server ended the old
  // session and `--resume`s a BRAND-NEW PTY, so the console must wipe the dead
  // session's screen (broadcast → every iframe clears its own terminal).
  onConsoleReset(callback: (tabId: string) => void): () => void
  // ─── Model ────────────────────────────────────────
  changeModel(tabId: string, model: string, engine?: AgentEngine, shownTurn?: unknown): void
  // ─── Agent engine (Claude / ChatGPT via codex) ─────
  requestCodexModels(tabId: string): void
  /** `preferences`: also answer with one fresh agent:preferences. */
  requestEngineModels(tabId: string, engine: AgentEngine, preferences?: boolean): void
  onEngineModels(callback: (tabId: string, data: EngineModelsPayload) => void): () => void
  setDefaultEngine(tabId: string, engine: AgentEngine): void
  newAgentSession(engine: AgentEngine, model?: string): void
  onAgentPreferences(callback: (tabId: string, data: AgentPreferencesPayload) => void): () => void
  onCodexModels(callback: (tabId: string, data: CodexModelsPayload) => void): () => void
  onCodexAuth(callback: (tabId: string, data: CodexAccountInfo) => void): () => void
  // ─── Model ────────────────────────────────────────
  getTabModel(tabId: string): Promise<string | null>
  // ─── Team messaging ──────────────────────────────────
  sendTeamMessage(teamName: string, agentName: string, message: string): Promise<void>
}
