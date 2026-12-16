import type { CodexModelInfo } from './engine-types.js'
import type { AgentEngine } from './engine-types.js'
import type { AgentEngineInfo } from './engine-types.js'

/** The server's shared ChatGPT account, as the chat may show it (no tokens). */
export interface CodexAccountInfo {
  loggedIn: boolean
  email?: string | null
  planType?: string | null
  error?: { kind: string; message: string; detail?: string } | null
}

export interface CodexModelsPayload {
  models: CodexModelInfo[]
  /** This server cannot run codex (not installed / does not start): the reason. */
  unavailable?: string | null
  account?: CodexAccountInfo
  error?: { kind: string; message: string; detail?: string }
}

/** engine:models — an engine's selector list from its server driver; the
 *  entries have the codex list's shape. `engine` null: the request was refused. */
export interface EngineModelsPayload {
  engine: AgentEngine | null
  models: CodexModelInfo[]
  error?: string
  /** This server cannot run the engine (not installed, does not start). */
  unavailable?: string | null
  /** The engine's account is not signed in: the reason. */
  signedOut?: string | null
}

/** Whether this Bridge server can run chats on an engine: signed in, signed
 *  out (with the reason) or not known yet (null — nothing is disabled). */
export interface EngineAuth {
  loggedIn: boolean | null
  reason: string | null
}

/** Claude and codex always; another engine once the server reports it. */
export type EngineAuthState = Record<'claude' | 'codex', EngineAuth> & Partial<Record<AgentEngine, EngineAuth>>

/** agent:preferences: the user's main agent and the engines' sign-in state. */
export interface AgentPreferencesPayload {
  defaultEngine?: AgentEngine
  auth?: EngineAuthState
  /** The registered engines, in registry order (newer servers). */
  engines?: AgentEngineInfo[]
  error?: string
}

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
  engine?: AgentEngine
  /** Model the new chat should start on (a GPT id for a codex chat). */
  model?: string
}

export interface ConnectionState {
  status: 'disconnected' | 'connecting' | 'connected' | 'error'
  authority: string
  /** Monotonic extension-host generation issued by the surviving supervisor. */
  authorityGeneration: number
  /** Monotonic manager sequence inside one extension-host generation. */
  authoritySequence: number
  /** Monotonic per-tab revision used to order snapshots and live events. */
  revision: number
  sessionId?: string
  error?: string
  resumeNotFound?: boolean
  /** Epoch ms of the scheduled reconnect. The UI counts down to it, which a
   *  message baked at schedule time ("in 8s") cannot do — that number is stale
   *  the moment it is written, so a user watching a long backoff could not tell
   *  a pending retry from a stalled one. */
  nextRetryAt?: number
  /** Which attempt the pending retry will be. Retries never stop, so this is
   *  what shows the loop is alive. */
  retryAttempt?: number
  transportFailure?: import('@kamin/bridge-contracts/transport-failure').TransportFailure
  /** Why the server keeps refusing this tab, from an allowlisted close code
   *  (BR-05B). Stays set across retries until the tab connects. */
  refusal?: ConnectionRefusal
  /** Allowlisted diagnostic only; the server-provided close reason is excluded. */
  closeCode?: number
  /** The server's input budget for this chat: the largest message it takes. */
  inputBytes?: number
  /** This tab's last workspace upload (hooks, skills, commands) failed; the
   *  next successful one clears it. Sending is not blocked by it. */
  workspaceSyncFailed?: boolean
}

/** A refusal the client can name without trusting server text. `session-limit`:
 *  close code 4002, the token already has the maximum number of sessions. */
export type ConnectionRefusal = 'session-limit'
