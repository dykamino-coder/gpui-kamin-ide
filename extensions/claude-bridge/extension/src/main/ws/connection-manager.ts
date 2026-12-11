import { refreshComponents } from '../sync/sync-client'
import { publishQuestionUndelivered } from '../question-undelivered'
import WebSocket from 'ws'
import { DEFAULT_WORKSPACE_PERMISSION, PERMISSION_RESET_NOTICE, nativePermission, permissionSelection, type PermissionSelection, workspacePermission as workspaceMode } from '../../../../server/src/shared/permission-policy'
import { capabilitiesOf } from '../../../../server/src/shared/engine-capabilities'
import { closeOwnedNotices, showOwnedNotice, tabConditionOwner } from '../notifications/toast-window'
import { randomUUID } from 'node:crypto'
import { appendStreamingText } from '../../shared/streaming-delta'
import { ipcMain, type BrowserWindow } from '@kaminide/host-compat'
import type {
  AgentEngine,
  AgentEngineInfo,
  ConnectionConfig,
  ConnectionRefusal,
  ConnectionState,
  PermissionDecision,
  SubmissionUpdate,
} from '../../shared/types'
import { KNOWN_ENGINES, LEGACY_ENGINE, undescribedEngine } from '../../shared/types'
import type { ClientMessage, ServerMessage } from '../../shared/mcp-protocol'
import { PermissionManager } from '../mcp/permission-manager'
import type { HostDeclaration } from '../mcp/host-declaration'
import { JsonlBatcher } from './jsonl-batcher'
import { backgroundShellSnapshot, disposeBackgroundShells, stopBackgroundShellForOwner } from '../mcp/tools/shell'
import { cancelMcpCall, type PendingMcpExecution, type PendingPermissionDecision } from './mcp-call-pipeline'
import { McpResultOutbox } from './mcp-result-outbox'
import { McpTaskExecutor } from './mcp-task-executor'
import { mcpExecutorJournal } from './mcp-executor-journal'
import { ClientCommands } from './client-commands'
import { SubmissionHandoff } from './submission-handoff'
import { RefusalRestores, type RefusalRestore } from './refusal-restores'
import { draftOf } from '../../../../webview/shared/workspace-draft'
import { SessionHelpSnapshots } from './session-help-snapshots'
import { CHANGED_WARNING, CLOSED_WARNING, EXPIRED_WARNING, ReconnectOutbox } from './reconnect-outbox'

const RETURNED_BY_ESCAPE = 'Returned to your input: Escape stopped the turn before this message was sent.'
import { TranscriptMirror } from './transcript-mirror'
import { toRendererConnectionState } from './connection-state'
import { recordConversationIdentity, type IdentityAction } from '../../incident-diagnostics'

/** How much of the local copy is painted before the network answers. The chat
 *  windows ~150 rows and grows on scroll, so a couple of thousand records is
 *  already more than the first screens need. */
const MIRROR_PAINT_RECORDS = 200
// Cap on how many cached records a reload replays into the renderer. The store
// is windowed there (STORE_WINDOW in JsonlViewer); older pages come back from the
// mirror on scroll-up. Kept a touch above the renderer window so the tail is
// fully covered after dedup.
const REPLAY_TAIL_MAX = 4500
/** Entries per jsonl-entries frame of a catch-up replay (the batcher's chunk size). */
const REPLAY_FRAME_ENTRIES = 150
import fs from 'fs'
import path from 'path'
import { SessionIdleTracker } from './session-idle-tracker'
import { handleServerMessage } from './handle-server-message'
import { chatReplayTail, isChatStoredEntry } from '../../shared/chat-stored-entries'
import { newestInFileOrder } from '../../shared/jsonl-cache-order'
import {
  handleHookExecute as runHookExecute,
  handleMcpCall as runMcpCall,
  tabWorkingDirectory,
  type McpCallCtx,
} from './mcp-call-pipeline'
import { waitForSessionClosed } from './session-close'
import { TranscriptDownload, type DownloadResult } from './transcript-download'
import { EntryKeyIndex } from './entry-key-index'
import { SubagentCache } from './subagent-cache'
import { describeLostFrame, LostFrames, readFrame } from './inbound-frames'
import { TerminalDrawnRelay } from './terminal-drawn-relay'

import type { TabInfo, WorkspacePermissionMode } from '../../shared/types'
export type PermissionMode = WorkspacePermissionMode

/** Streaming protocol this client speaks. >=1 tells the server to send
 *  incremental `streaming:delta` frames between boundary snapshots instead of a
 *  full snapshot every tick — O(n) bytes over a turn instead of O(n²). */
const CLIENT_STREAM_PROTOCOL = 1

/**
 * Connection states:
 * - disconnected: no active connection
 * - connecting: WebSocket opening
 * - connected: WebSocket open, session:create sent, waiting for session:created
 * - authenticated: session:created received, sessionId stored — fully operational
 * - error: connection failed or session error
 */
export type ExtendedStatus = 'disconnected' | 'connecting' | 'connected' | 'authenticated' | 'error'

export interface ExtendedConnectionState {
  status: ExtendedStatus
  sessionId?: string
  error?: string
  resumeNotFound?: boolean
  /** Epoch ms of the scheduled reconnect + which attempt it will be. Forwarded
   *  to the renderer so the status dot can count down to it instead of showing
   *  a delay that was already stale when it was written. */
  nextRetryAt?: number
  retryAttempt?: number
  refusal?: ConnectionRefusal
  closeCode?: number
  /** The server's input budget for this chat (session:created), kept across
   *  reconnects: the largest message it can take. */
  inputBytes?: number
}

/** Server close code for "this token already has the maximum number of
 *  sessions" (`session-ws.ts`, SessionAdmissionError kind `token`). */
export const SESSION_LIMIT_CLOSE_CODE = 4002
const INVALID_TOKEN_CLOSE_CODE = 4001
/** The server gave this chat's session to a connection that resumed it later
 *  (session-ws.ts closes the earlier socket with this code). */
export const SESSION_TAKEN_CLOSE_CODE = 4003
export const SESSION_TAKEN_NOTICE =
  'This chat was opened in another window, which now holds it. Choose Retry to continue it here.'

/** The refusal that stays on the tab: set by a session-limit close, kept
 *  through the reconnect states that follow, cleared once the tab connects or
 *  is disconnected on purpose (BR-05B). */
export function stickyRefusal(
  previous: ConnectionRefusal | undefined,
  next: Pick<ExtendedConnectionState, 'status' | 'closeCode'>,
  intentional: boolean,
): ConnectionRefusal | undefined {
  // A new admission decision supersedes the previous refusal. Losing the
  // transport alone provides no such decision.
  if (next.status === 'authenticated' || intentional || next.closeCode === INVALID_TOKEN_CLOSE_CODE) return undefined
  if (next.closeCode === SESSION_LIMIT_CLOSE_CODE) return 'session-limit'
  return previous
}

// Reconnect backoff constants
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 30000
const RECONNECT_MULTIPLIER = 2
// The connection must stay authenticated this long before the backoff counter
// resets — dampens a close-right-after-auth flap into a graceful backoff.
const STABLE_RESET_MS = 10_000
// A reconnect only reloads the webview if the socket had been open at least this
// long before dropping. Below this, a re-open is treated as startup churn (would
// otherwise reload onto the user's first turn and kill its live streaming).
const RECONNECT_RELOAD_GRACE_MS = 30000
// Minimum gap between two webview reloads. On an UNSTABLE connection the socket
// flaps repeatedly; without this each flap fired another full `location.reload()`
// (re-parse the ~2MB webview bundle + re-render the whole JSONL backlog, all
// synchronous on the shared renderer thread) → a reload STORM that froze the
// window ("Not Responding"). One reload re-establishes the subs; coalesce the
// rest so a flapping link degrades to at most one reload per window, keeping the
// app responsive between blips instead of wedged.
const RECONNECT_RELOAD_DEBOUNCE_MS = 60000
// The socket can be OPEN + healthy (pings/pongs flow, heartbeat happy) yet never
// get a `session:created`/`session:restarted` back — e.g. the server restarted
// and the `session:resume` response was lost, or the CLI is slow to spawn under a
// reconnect storm. The external status maps this to "connecting" forever ("stuck
// Reconnecting to bridge"). If the session isn't ESTABLISHED within this window,
// tear the socket down so `close` fires and scheduleReconnect retries.
const SESSION_ESTABLISH_TIMEOUT_MS = 25000
// NOT raised for size: a 36MB installer downloads from this same box in ~2s, so
// 20MB of transcript is nowhere near 30s. A download that "never arrives" is
// therefore a FAILURE, not a slow transfer — and stretching the window only made
// the user wait longer for the error. Keep it short so the failure surfaces fast.
// (Applied as DOWNLOAD_TIMEOUT_MS in transcript-download.ts.)
// After this many consecutive establish-timeouts or fast resumed exits the user
// is OFFERED a fresh conversation. The stored id is never dropped on its own
// (INC-2026-0070): a server restart, a reconnect storm or a slow cold resume of a
// long transcript looks exactly like this, and silently switching to session:create
// rebound the tab to a new, empty conversation for good.
const MAX_RESUME_FAILURES_BEFORE_FRESH = 3
// A resume that AUTHENTICATES (session:created) and then the CLI exits within this
// window is a "ghost resume" loop: the server passed `--resume <id>` to a CLI that
// can't find the conversation, so it exits 1 immediately. The establish-timer only
// counts sessions that NEVER authenticated, and `authenticated` zeroes its counter
// — so this fast created→exit blink slips through forever ("chat dies, doesn't
// recover"). A separate counter that authenticated does NOT reset breaks it.
const RESUME_LOOP_ALIVE_MS = 8000

// The supervising kamin-host owns the cross-respawn generation and injects it
// into every child. A local sequence orders replacement managers created inside
// one healthy child without depending on wall-clock time.
const parsedHostGeneration = Number.parseInt(process.env.KAMIN_EXTHOST_GENERATION ?? '0', 10)
const CONNECTION_AUTHORITY_GENERATION =
  Number.isSafeInteger(parsedHostGeneration) && parsedHostGeneration >= 0 ? parsedHostGeneration : 0
let lastConnectionAuthoritySequence = 0

/** The server's outcome of a conversation deletion. */
export interface DeletionResult {
  ok: boolean
  error?: string
}
/** An engine's own cleanup (agy's `conversations clean`) can take a while. */
const DELETION_TIMEOUT_MS = 60_000

export class ConnectionManager {
  private disposed = false
  private helpSnapshots = new SessionHelpSnapshots()
  private submissions = new SubmissionHandoff((update) =>
    this.window.webContents.send('session:submission', this.tabId, update),
  )
  private outbox = new ReconnectOutbox(
    (update) => this.window.webContents.send('session:submission', this.tabId, update),
    (held) => this.returnToComposer(held.id, held.text, EXPIRED_WARNING, held.original),
  )
  private restores = new RefusalRestores()
  /** The server session the last authenticated socket belonged to. */
  private authenticatedSessionId: string | undefined
  private lostFrames = new LostFrames()
  // The server holds this chat's CLI while its console output is not drawn;
  // the views report what they drew, the server hears the slowest view.
  private drawnRelay = new TerminalDrawnRelay<unknown>((total) => this.send({ type: 'session:drawn', total }))
  private handoffWait?: {
    sessionId?: string
    finish: (transferable?: string[]) => void
  }
  private reconnectAfterHandoff = false
  // Shared cache of the last tree update (all connections share one tree per token)
  static lastTree: unknown[] | null = null
  // Optional callback to enrich tree with tab metadata before sending to renderer
  static enrichTree: ((tree: any[]) => void) | null = null
  // Optional callback when session info (effort/model) arrives from server
  static onWorkspacePermission: ((tabId: string, mode: WorkspacePermissionMode) => void) | null = null
  static onSessionInfo: ((tabId: string, effort?: string, model?: string) => void) | null = null
  // The server told this tab the user's main agent (agent:preferences).
  static onAgentPreferences: ((tabId: string, engine: AgentEngine) => void) | null = null
  // Optional callback when session title arrives from server
  static onSessionTitle: ((tabId: string, title: string) => void) | null = null
  // Optional callback when conversationId is discovered (for session saving)
  static onConversationId: ((tabId: string, conversationId: string | null) => void) | null = null
  // A conversation the server started in this tab while the tab kept its own
  // identity (INC-2026-0070 hold): record it in history without rebinding the tab.
  static onDetachedConversation: ((tabId: string, conversationId: string) => void) | null = null
  // Optional callback when session is authenticated — used to send external tool schemas
  static onAuthenticated: ((connection: ConnectionManager) => void) | null = null
  // Optional callback to get external MCP tool schemas for session:create
  static getExternalToolSchemas:
    | (() => Array<{
        name: string
        description: string
        inputSchema: Record<string, unknown>
      }>)
    | null = null
  // The user's standing instructions for the current token. Read at session
  // start (create AND resume — a resume respawns the CLI, so it must carry them
  // too) and APPENDED server-side to the technical system prompt. A hook rather
  // than a config field so an edit applies to the next session without
  // rebuilding the connection.
  static getBasePrompt: ((cwd?: string) => string) | null = null
  // Optional gate resolved once the external MCP servers have settled (connected
  // or failed), bounded so a hung server can't stall session start. Awaited
  // BEFORE session:create/resume so the CLI's initial context already carries the
  // full external tool set — otherwise stdio servers finish connecting a few
  // seconds AFTER the session prompt is built, push the tool count past the CLI's
  // deferred-tools threshold, and the CLI yanks already-active tools out of the
  // set mid-turn (a `deferred_tools_delta` the model reads as "Read disconnected").
  // Resolves instantly once the initial discovery is done, so only the first
  // session after a cold launch pays the wait.
  static whenExternalToolsReady: (() => Promise<void>) | null = null
  // What this host can execute (built-in tools, platform, place). Sent with
  // session:create/resume so the server serves exactly these tools and words
  // its instructions for this host; unset → the server's legacy full set.
  static getHostDeclaration: (() => Promise<HostDeclaration | undefined>) | null = null
  // Last resolved declaration, for the synchronous resume path.
  static hostDeclaration: HostDeclaration | undefined
  // Notification hooks — fired so main/index.ts can spawn background-toast
  // mini-windows when the user is not looking at the main window.
  static onElicitationRequest:
    ((tabId: string, payload: { requestId: string; toolName: string; message: string }) => void) | null = null
  static onElicitationResolved: ((tabId: string, requestId: string) => void) | null = null
  static onSessionIdle: ((tabId: string, title: string) => void) | null = null
  // VSIX: per-tab connection status + working state → mirrored onto the owning
  // KaminIDE session's metadata (status dot) by SessionsBridge.
  static onStatus: ((tabId: string, status: ConnectionState['status']) => void) | null = null
  static onActivity: ((tabId: string, working: boolean, hookDriven: boolean) => void) | null = null

  private ws: WebSocket | null = null
  private state: ExtendedConnectionState = { status: 'disconnected' }
  private readonly stateAuthority = randomUUID()
  private readonly stateAuthorityGeneration = CONNECTION_AUTHORITY_GENERATION
  private readonly stateAuthoritySequence = ++lastConnectionAuthoritySequence
  /** Orders every state publication for this tab across async WS callbacks. */
  private stateRevision = 0
  prepareHookSnapshot?: () => Promise<boolean>
  private hookSyncFailed = false
  private config: ConnectionConfig
  private window: BrowserWindow

  // Reconnect
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  // Heartbeat watchdog. Server sends ping every 15s; we listen for the implicit
  // pong responses through ws.on('pong') AND for any inbound traffic. If 30s
  // pass with neither, we tear the socket down ourselves — half-open
  // connections (laptop suspend, VPN drop, NAT timeout) never surface a
  // 'close' event from the OS otherwise.
  private executorAnnouncement: Promise<void> | undefined
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null
  private lastHeartbeatAt: number = 0
  // Session-establishment watchdog: armed after session:create/resume is sent,
  // cleared when the server confirms (state → authenticated). See close-storm note.
  private establishTimer: ReturnType<typeof setTimeout> | null = null
  private establishFailures = 0
  // Ghost-resume loop breaker (see RESUME_LOOP_ALIVE_MS). Tracks when the last
  // session:created landed and how many resumes authenticated-then-died fast.
  private lastSessionCreatedAt = 0
  private rapidResumeExits = 0
  // INC-2026-0070 identity guard. `identityHold` is set when the server could
  // not resume the stored conversation and started a fresh one: the tab keeps
  // its id, and the server's new id is only adopted on an explicit user choice.
  // `resumeParked` pauses auto-reconnect after repeated fast resumed exits.
  // `identityNoticeShown` keeps one notice per episode.
  private pendingNewConversation = false
  private identityHold: { pendingId: string | null } | null = null
  private conversationIdentityRevision: {
    sessionId: string
    revision: number
  } | null = null
  private resumeParked = false
  /** A refusal the server says would repeat (`session:error` retry:false):
   *  every automatic retry started one more session that was refused the
   *  same way and replaced the reason with "Reconnecting...". Held until an
   *  explicit connect or retry. */
  private heldRefusal: string | null = null
  private identityNoticeShown = false
  private reconnectAttempt = 0
  // Stability gate for the backoff reset. The server confirming the session
  // (authenticated) does NOT immediately zero reconnectAttempt — a socket that
  // authenticates then drops seconds later (flaky prod link, a server that
  // closes right after resume) would otherwise reset the backoff on every cycle
  // and reconnect every base-delay (~1s), showing as a fast "Reconnecting…"
  // blink. We only reset once the connection has STAYED authenticated for
  // STABLE_RESET_MS; a close before then keeps the backoff escalating so a
  // flapping link settles instead of hammering. A genuine one-off blip still
  // recovers fast (its prior stable period already reset the counter).
  private stabilityTimer: ReturnType<typeof setTimeout> | null = null
  private intentionalDisconnect = false
  // True once the socket has opened at least once. A SECOND+ open is a
  // reconnect (server/container restart, network blip): we send `bridge:reconnected`
  // so the webview cleanly RE-SUBSCRIBES its event handlers (bridge-shim bumps a
  // signal → useBridgeListeners re-runs) and re-pulls missed entries — the subs
  // can otherwise go stale and silently swallow streaming+JSONL. NB: the webview
  // no longer reloads the iframe on this — it re-subscribes in place
  // (fix_webview_subs_drop_on_reconnect / bridge-shim `bridge:reconnected`).
  private hasOpenedBefore = false
  // Timestamp of the previous ws 'open'. A re-open that follows the previous one
  // quickly is STARTUP CHURN (initial connect retry / early re-resolve), not a
  // real mid-session reconnect. Resyncing then would land on the user's first
  // turn, so we only resync when the socket had been up for a while — a genuine
  // long-lived session that dropped and came back.
  private lastOpenAt = 0
  // Timestamp of the last `bridge:reconnected` we sent — the storm guard
  // (RECONNECT_RELOAD_DEBOUNCE_MS; the webview debounces resubscribe via this).
  private lastReloadAt = 0

  private readonly recentMcpCalls = new Map<string, number>()
  private mcpSessionId: string | null = null
  private mcpTaskOwner: string | undefined
  private sessionEndProtocol = false
  private readonly commands: ClientCommands
  private readonly mcpResults = new McpResultOutbox((frame) => {
    if (this.ws?.readyState !== WebSocket.OPEN || this.ws.bufferedAmount + Buffer.byteLength(frame) > 4 * 1024 * 1024)
      return false
    this.ws.send(frame)
    return true
  })

  // Pending MCP calls (requestId → { toolName, input })
  private pendingMcpCalls = new Map<string, PendingMcpExecution>()

  // Permission responses waiting to be resolved
  private pendingPermissions = new Map<string, (decision: PendingPermissionDecision) => void>()
  /** Elicitations this session asked and the person has not answered yet. */
  private pendingElicitations = new Set<string>()
  /** The server's last usage snapshot: it comes only when the CLI's status
   *  line changes, so a page that reloads gets it from here. */
  private lastUsage: object | undefined

  private idleTracker: SessionIdleTracker

  // Cached JSONL data for replay after renderer reload
  private cachedJsonlEntries: any[] = []
  // По cacheKey (agentId — хэш файла) храним И имя агента: реплей из кэша
  // обязан слать НАСТОЯЩЕЕ agentName — под ключом-хэшем вид агента по имени
  // записи не находил («No messages from this agent yet» после рестарта).
  // Bounded and deduplicated (subagent-cache.ts): every resync replays them.
  private cachedSubagentEntries = new SubagentCache()
  // Keys of cachedJsonlEntries, kept between batches (entry-key-index.ts).
  private readonly jsonlKeys = new EntryKeyIndex()
  private cachedJsonlStatus: any = null
  // Server's authoritative compact-segment index (delivered with replayComplete).
  // Held so an on-demand `loadBoundaries` re-request answers instantly; nulled on
  // compaction. Replaces the old mirror-computed index, which was blind to
  // out-of-window segments and inflated by resume-duplicated records.
  private lastSegmentIndex: {
    boundaries: { ts: string }[]
    counts: number[]
  } | null = null
  // The latest in-flight streaming assistant entry (proxy stub). JSONL replay
  // only recovers CANONICAL entries; a turn still generating has no canonical
  // yet, so a webview reload mid-turn (startup re-resolve, reconnect, settings
  // reload) would lose its live word-by-word render until the canonical lands.
  // We cache the newest streaming stub and re-emit it on replay so the animation
  // resumes. Cleared when the turn finalizes (non-streaming entry) or the tab
  // resets. A stale re-emit is harmless — the client drops it once the canonical
  // for that message.id exists (applyStreamingEntry guard).
  private cachedStreamingEntry: any = null

  private batcher: JsonlBatcher

  // Permission mode (controls which tools need user approval)
  private permissionMode: PermissionMode = DEFAULT_WORKSPACE_PERMISSION
  private permissionChoice: PermissionSelection | undefined
  private permissionResetNotice = false
  private restoredWorkspacePermission = false
  private appliedPermissionChoice: string | undefined
  private permissionRetryReason: string | undefined
  private workspaceAwaitsEngine = false
  private hibernating = false
  private permissionManager = new PermissionManager()

  private tabId: string
  /** Читается claude-bridge.getSessionInfo (тест-команды) — потому public. */
  lastModel: string | null = null
  lastEffort: string | null = null
  private conversationId: string | null = null
  private settingsDir: string | null = null
  /** The transcript download of this connection (one at a time, by transfer id). */
  private readonly download = new TranscriptDownload(
    (msg) => this.sendRaw(msg),
    (p) => this.window.webContents.send('jsonl:download-progress', this.tabId, p),
  )

  /** Local copy of this session's transcript, so a restart doesn't re-pull it
   *  over the network. Created once the conversation id is known — that is the
   *  file's identity. Absent (no id yet, or no cache dir) simply means no
   *  mirroring this run; the session works exactly as before. */
  private mirror: TranscriptMirror | null = null
  /** Fingerprint the server last reported for the transcript file. Stored with
   *  the mirror so a later run can prove its copy is still a prefix. */
  private mirrorHead: string | null = null

  constructor(
    config: ConnectionConfig,
    window: BrowserWindow,
    tabId: string,
    conversationId?: string,
    restoredPermission?: unknown,
    restoredSelection?: unknown,
  ) {
    if (restoredPermission !== undefined) {
      this.restoredWorkspacePermission = true
      this.permissionMode = workspaceMode(restoredPermission) ?? 'ask'
    }
    this.permissionChoice = permissionSelection(restoredSelection)
    // PR 1397 wrote Antigravity's automatic 'ask' without recording its origin.
    // Migrate legacy Antigravity metadata without a saved origin to the default
    // policy, and emit the reset notice only when the effective mode changes.
    if (
      !this.permissionChoice &&
      capabilitiesOf(config.engine)?.autoAskStoredWithoutOrigin === true &&
      (restoredPermission === 'ask' || restoredPermission === DEFAULT_WORKSPACE_PERMISSION)
    ) {
      const effectiveBeforeReset = this.permissionMode
      this.permissionChoice = { workspace: DEFAULT_WORKSPACE_PERMISSION, engine: DEFAULT_WORKSPACE_PERMISSION, origin: 'default' }
      this.permissionResetNotice = effectiveBeforeReset !== DEFAULT_WORKSPACE_PERMISSION
    }
    if (!this.permissionChoice && restoredPermission === undefined)
      this.permissionChoice = { workspace: DEFAULT_WORKSPACE_PERMISSION, engine: DEFAULT_WORKSPACE_PERMISSION, origin: 'default' }
    if (this.permissionChoice) this.permissionMode = this.permissionChoice.workspace
    this.config = config
    this.engine = config.engine
    this.pendingModel = config.model ?? null
    this.window = window
    this.tabId = tabId
    this.commands = new ClientCommands(
      tabId,
      (event, value) => window.webContents.send(event, tabId, value),
      // The server's snapshot went stale without a new round: ask once.
      () => {
        if (this.commands.needsServerList(this.state.sessionId ?? '')) this.send({ type: 'commands:list' })
      },
    )
    if (conversationId) this.conversationId = conversationId
    this.logIdentity('bind', { reason: conversationId ? 'restored' : 'none' })
    this.batcher = new JsonlBatcher(window, tabId)
    this.idleTracker = new SessionIdleTracker((rawTitle) => {
      this.retryPermissionChoice()
      ConnectionManager.onSessionIdle?.(this.tabId, rawTitle)
    })
  }

  /** Requested engine of a new chat, replaced by the server's answer. */
  private engine: AgentEngine | undefined
  /** Model the tab asked for, applied once after the first session:created. */
  private pendingModel: string | null = null
  /** Last model chosen in this chat. A chat without a conversation yet has
   *  nothing on the server that remembers it: after a server restart the next
   *  session:create came back on the default model (Sonnet picked, Opus back).
   *  It is re-applied to every fresh session:create of this tab. */
  private chosenModel: string | null = null

  // Background (warm-pool) tab: live transcript/streaming forwarding to the
  // webview is off until the tab is first shown (see JsonlBatcher.muted).
  private rendererMuted = false

  /** Shown in a view at least once: unmuting it is a return, not a first reveal. */
  private rendererShown = false

  /** Muted while it is not the shown tab. Coming back after transcript
   *  entries were withheld replays the cache, because the view still holds the
   *  older transcript and would not ask for it (a first reveal finds its store
   *  empty and asks itself). */
  setRendererMuted(muted: boolean): void {
    const behind = !muted && this.rendererMuted && this.rendererShown && this.batcher.takeWithheld()
    this.rendererMuted = muted
    this.batcher.setMuted(muted)
    if (!muted) this.rendererShown = true
    if (behind) this.replayJsonlToRenderer()
  }

  getLastModel(): string | null {
    return this.lastModel
  }
  getTabId(): string {
    return this.tabId
  }
  getSettingsDir(): string | null {
    return this.settingsDir
  }
  claudePermissions: TabInfo['claudePermissions']
  codexCollaboration: TabInfo['codexCollaboration']

  changeClaudePermissionMode(mode: string, sessionId: string): void {
    // Any engine whose server session publishes permission modes: only such a
    // session has them (the engine's own are dropped on an engine change).
    if (this.state.status !== 'authenticated' || !sessionId || sessionId !== this.getSessionId()) return
    if (this.claudePermissions?.available.includes(mode))
      this.send({
        type: 'session:change-claude-permission-mode',
        sessionId,
        mode,
      })
  }

  changeCodexCollaboration(mode: string, sessionId: string): void {
    // Only an engine with collaboration modes published them for this session.
    if (
      sessionId === this.getSessionId() &&
      this.codexCollaboration &&
      (mode === 'default' || (mode === 'plan' && this.codexCollaboration.available.includes(mode)))
    ) {
      this.send({ type: 'session:codex-collaboration', mode, sessionId })
    }
  }

  getWorkspacePermission(): PermissionMode {
    return this.permissionMode
  }

  setPermissionMode(value: string): boolean {
    const mode = workspaceMode(value)
    if (!mode) return false
    if (mode !== this.permissionMode) {
      this.permissionMode = mode
      const sessionId = this.getSessionId()
      if (this.state.status === 'authenticated' && sessionId)
        this.sendRaw({ type: 'session:workspace-permission', sessionId, mode })
      for (const respond of [...this.pendingPermissions.values()]) respond('cancelled')
      ConnectionManager.onWorkspacePermission?.(this.tabId, mode)
      ConnectionManager.onSessionInfo?.(this.tabId)
    }
    return true
  }
  /** A user choice controls both approval layers and is durable even if unchanged. */
  selectPermissionMode(value: string, workspaceOnly = false): boolean {
    const mode = workspaceMode(value)
    if (!mode) return false
    const previous = this.permissionChoice
    const beforePlan = mode === 'readOnly'
      ? previous?.beforePlan ?? { workspace: this.permissionMode, engine: previous?.engine }
      : undefined
    this.permissionChoice = { workspace: mode, engine: workspaceOnly ? (previous?.engine ?? this.permissionMode) : mode, origin: 'manual',
      ...(beforePlan ? { beforePlan } : {}) }
    this.permissionResetNotice = false
    if (!workspaceOnly) {
      this.appliedPermissionChoice = undefined
      this.permissionRetryReason = undefined
    }
    // A Console choice is one change of both layers: while the engine has not
    // run the new mode (it restarts for it, or refused: busy), Bridge's tools
    // keep theirs too. The choice stays pending and applies with the engine.
    this.workspaceAwaitsEngine = !workspaceOnly && this.engineMustConfirm()
    if (this.workspaceAwaitsEngine) ConnectionManager.onSessionInfo?.(this.tabId)
    else {
      const changed = mode !== this.permissionMode
      this.setPermissionMode(mode)
      if (!changed) ConnectionManager.onWorkspacePermission?.(this.tabId, mode)
    }
    if (!workspaceOnly) this.applyPermissionChoice()
    return true
  }

  /** The chat's engine runs permission modes of its own, offers the one the
   *  saved choice asks of it, and does not run it yet. A mode it never offered
   *  (or no report of its modes yet) will not be confirmed: nothing to wait for. */
  private engineMustConfirm(): boolean {
    if (this.engineModes() !== 'session') return false
    const target = this.targetNativeMode()
    const engine = this.claudePermissions
    return !!target && !!engine?.available.includes(target) && engine.selected !== target
  }

  /** The engine now runs the chosen mode: the tools half follows it. */
  private settlePendingWorkspace(): void {
    if (!this.workspaceAwaitsEngine || this.engineMustConfirm()) return
    this.workspaceAwaitsEngine = false
    const mode = this.permissionChoice?.workspace
    if (!mode) return
    const changed = mode !== this.permissionMode
    this.setPermissionMode(mode)
    if (!changed) ConnectionManager.onWorkspacePermission?.(this.tabId, mode)
  }

  /** A Console choice the engine has not applied yet (see selectPermissionMode). */
  permissionPending(): boolean {
    return this.workspaceAwaitsEngine
  }

  /** Native mode the saved choice asks of this engine, if the choice names one. */
  private targetNativeMode(): string | undefined {
    if (!this.permissionChoice?.engine) return
    const info = ConnectionManager.engines.find(info => info.id === this.getEngine())
    return nativePermission(this.permissionChoice.engine, !!info?.workspacePermissionsFollowMode)
  }

  /** A refused engine change is sent again once the chat settles. */
  private retryPermissionChoice(): void {
    if (!this.permissionRetryReason) return
    this.appliedPermissionChoice = undefined
    this.applyPermissionChoice()
  }

  /** Plan reported by the engine (Console, restore) records the state to return to. */
  private enterPlanMode(): void {
    const choice = this.permissionChoice
    if (choice?.beforePlan) return
    this.permissionChoice = { workspace: 'readOnly', engine: 'readOnly', origin: choice?.origin ?? 'manual',
      beforePlan: { workspace: this.permissionMode, engine: choice?.engine } }
    this.appliedPermissionChoice = undefined
    if (this.permissionMode === 'readOnly') ConnectionManager.onWorkspacePermission?.(this.tabId, 'readOnly')
    else this.setPermissionMode('readOnly')
  }

  private applyPermissionChoice(): void {
    if (!this.permissionChoice?.engine || this.state.status !== 'authenticated' || this.engineModes() !== 'session') return
    const sessionId = this.getSessionId()
    const mode = this.targetNativeMode()!
    const key = JSON.stringify([this.getEngine(), sessionId, mode])
    if (!sessionId || !this.claudePermissions?.available.includes(mode) || this.appliedPermissionChoice === key) return
    this.appliedPermissionChoice = key
    if (this.claudePermissions.selected !== mode) this.changeClaudePermissionMode(mode, sessionId)
  }

  getPermissionSelection(): PermissionSelection | undefined {
    return this.permissionChoice
  }

  /** Approval restores the policy that preceded Plan, including after restart. */
  finishPlanMode(nativeExit = false): void {
    const before = this.permissionChoice?.beforePlan
    if (!before) return
    const { beforePlan: _done, ...rest } = this.permissionChoice!
    this.permissionChoice = { ...rest, workspace: before.workspace, engine: before.engine }
    this.setPermissionMode(before.workspace)
    ConnectionManager.onWorkspacePermission?.(this.tabId, this.permissionMode)
    // Both layers return to the pre-Plan state. A busy engine refuses the
    // native half; that refusal is retried at the next idle point.
    this.appliedPermissionChoice = undefined
    if (!nativeExit) this.applyPermissionChoice()
    ConnectionManager.onSessionInfo?.(this.tabId)
  }

  private permissionNotice(): any[] {
    return this.permissionResetNotice ? [{ type: 'system', subtype: 'permissions_reset',
      uuid: `permissions-reset:${this.conversationId ?? this.tabId}`, content: PERMISSION_RESET_NOTICE }] : []
  }

  getSessionId(): string | undefined {
    return this.state.sessionId
  }

  /** The CLI conversation id — also the JSONL's basename on the server, so a
   *  download can name its file WITHOUT first fetching the transcript. */
  getConversationId(): string | null {
    return this.conversationId
  }

  /** True while the server runs a fresh conversation the tab has not adopted. */
  isIdentityHeld(): boolean {
    return this.identityHold !== null
  }

  private logIdentity(
    action: IdentityAction,
    extra: {
      next?: string | null
      reason?: Parameters<typeof recordConversationIdentity>[1]['reason']
      count?: number
    } = {},
  ): void {
    try {
      recordConversationIdentity(this.tabId, {
        action,
        stored: this.conversationId,
        ...extra,
      })
    } catch {
      /* diagnostics never affect the session */
    }
  }

  /**
   * Initiate WebSocket connection to server. On open, sends session:create
   * with auth token (or session:resume when we have a previous conversationId).
   */
  connect(): void {
    if (this.handoffWait) {
      this.reconnectAfterHandoff = true
      return
    }
    if (this.disposed) return
    if (this.ws) this.disconnect()

    this.intentionalDisconnect = false
    // An explicit connect is the user's retry of a held refusal.
    this.heldRefusal = null
    this.setState({ status: 'connecting' })

    // Ensure WS protocol + idempotent `/ws/session` suffix. Stored config can
    // already include the path (older gate modal used to write it), and
    // appending a second copy made the socket hang in "Connecting" forever.
    // Force `localhost` → `127.0.0.1`: on Windows `localhost` resolves to IPv6
    // `::1` first, but a WSL/podman port-forward (wslrelay) listens on IPv4 only,
    // so every connect wastes a dead `::1` attempt before falling back — which
    // showed as slow connects / reconnect churn. IPv4 is direct and stable.
    const base = this.config.serverUrl
      .replace(/^http/, 'ws')
      .replace(/\/+$/, '')
      .replace(/\/ws\/session$/, '')
      .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1')
    const wsUrl = `${base}/ws/session`

    try {
      this.ws = new WebSocket(wsUrl)
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err)
      this.setState({
        status: 'error',
        error: `Failed to create WebSocket: ${errMsg}`,
      })
      this.scheduleReconnect()
      return
    }

    this.ws.on('open', () => {
      // The server counts console output per connection.
      this.drawnRelay.reset()
      this.setState({ status: 'connected' })
      this.startHeartbeat()
      // Suppress the "Session finished" toast for the attach-replay window: the
      // server resends cached status (possibly a stale isWorking:true) right after
      // open, whose working→idle would otherwise fire a bogus toast on session open.
      this.idleTracker.armSettle()
      // A reconnect (not the first open): the server is resuming this session,
      // but the webview's event subs may have gone stale during the drop. Send
      // `bridge:reconnected` so it re-subscribes in place (bridge-shim's module-
      // level handler survives the wedge; NO iframe reload). Guard on uptime:
      // only a socket that had been open a while (a real mid-session reconnect)
      // triggers it — a quick startup re-open is churn that would resync onto the
      // first turn needlessly.
      const now = Date.now()
      const sinceLastOpen = this.lastOpenAt ? now - this.lastOpenAt : Infinity
      this.lastOpenAt = now
      const isReconnect = this.hasOpenedBefore
      this.hasOpenedBefore = true
      // Resync only a genuine mid-session reconnect (uptime past the grace), and
      // at most once per debounce window so a flapping link can't storm re-subs.
      // A suppressed resync is safe: the socket is back and streaming resumes;
      // the last resync already re-established the subs.
      if (
        isReconnect &&
        sinceLastOpen > RECONNECT_RELOAD_GRACE_MS &&
        now - this.lastReloadAt > RECONNECT_RELOAD_DEBOUNCE_MS
      ) {
        this.lastReloadAt = now
        try {
          this.window.webContents.send('bridge:reconnected')
        } catch {
          /* window gone */
        }
      }
      // Defer session:create/resume until the external MCP servers have settled
      // so the CLI's initial tool set is complete (see whenExternalToolsReady).
      // The gate is bounded and resolves instantly on a warm start / reconnect,
      // so this never actually waits except on the first cold-launch session.
      const sock = this.ws
      if (sock) void this.startSession(sock)
      // The session's first Bash/Grep call should not pay for the shell
      // snapshot and binary lookups; start them now, once per host.
      void import('../mcp/tools/shell-prewarm').then((m) => m.prewarmShellTools()).catch(() => {})
    })

    this.ws.on('message', (raw) => this.receiveFrame(raw))

    this.ws.on('pong', () => {
      this.lastHeartbeatAt = Date.now()
    })
    this.ws.on('ping', () => {
      this.lastHeartbeatAt = Date.now()
    })

    this.ws.on('close', (code, reason) => {
      this.stopHeartbeat()
      this.clearEstablishTimer() // socket gone; the next open re-arms it
      // Dropped before proving stable → keep the escalating backoff (don't let a
      // pending stability reset fire and restart the blink at the base delay).
      this.clearStabilityTimer()
      this.ws = null
      if (this.handoffWait) { this.handoffWait.finish(); return }
      if (!this.intentionalDisconnect) {
        this.closedByPeer(code, reason?.toString() || '')
      } else {
        this.setState({ status: 'disconnected' })
      }
    })

    this.ws.on('error', (err) => {
      this.setState({ status: 'error', error: err.message })
      // The 'close' event will fire after 'error', which handles reconnect
    })
  }

  /** Send the initial session:create/resume once external MCP tools are ready,
   *  so the CLI builds its context with the complete tool set (no mid-turn
   *  deferred-tools churn). Bounded wait — instant on warm start / reconnect. */
  private async startSession(sock: WebSocket): Promise<void> {
    try {
      await ConnectionManager.whenExternalToolsReady?.()
    } catch {
      /* proceed with whatever connected */
    }
    // Probed once per process; later sessions reuse it without another tick.
    if (!ConnectionManager.hostDeclaration && ConnectionManager.getHostDeclaration) {
      try {
        ConnectionManager.hostDeclaration = await ConnectionManager.getHostDeclaration()
      } catch {
        /* no declaration: the server keeps its legacy full tool set */
      }
    }
    // A reopened chat does not wait for the hook upload: the server shows its
    // history at once and starts the CLI after `session:config-ready`.
    const configPending = !!this.prepareHookSnapshot && !!this.conversationId && !this.pendingNewConversation
    if (configPending) this.awaitConfig(sock)
    // Warm tabs and reconnects can enter here without TabManager's initial
    // upload. Its successful sync is debounced; a failed upload gets a retry.
    else if (this.prepareHookSnapshot) {
      const ready = await this.prepareHookSnapshot().catch(() => false)
      if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return
      this.hookSyncFailed = !ready
    }
    const host = ConnectionManager.hostDeclaration
    // A replacement child has no in-memory Agent projection. A disk cursor
    // alone can return an empty delta and never rebuild the retained panels.
    const needsRespawnHistory = this.stateAuthorityGeneration > 1 && this.cachedJsonlEntries.length === 0
    const cursor =
      this.conversationId && !this.pendingNewConversation && !needsRespawnHistory ? await this.getMirrorCursor() : null
    // A reconnect may have swapped the socket while we waited — never write to a
    // stale or closed pipe (the current socket runs its own startSession).
    if (this.ws !== sock || sock.readyState !== WebSocket.OPEN) return
    const externalTools = ConnectionManager.getExternalToolSchemas?.() ?? []
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd) ?? ''
    // Where THIS machine mirrors the full transcript (uncapped, append-only). The
    // server embeds it in the CLI's system prompt so Claude — whose file tools run
    // on the user's machine (user-tools MCP), the same machine — can read back its
    // own history (incl. turns a /compact dropped from context). Absolute so it
    // resolves regardless of the tool shell's cwd/env.
    const cacheDir = process.env.KAMIN_CACHE_DIR
    const transcriptMirrorDir = cacheDir ? path.join(cacheDir, 'transcripts') : undefined
    this.logIdentity(this.conversationId && !this.pendingNewConversation ? 'send-resume' : 'send-create')
    if (this.conversationId && !this.pendingNewConversation) {
      this.sendRaw({
        type: 'session:resume',
        workspacePermission: this.permissionMode,
        ...(this.lastEffort || this.config.effort ? { effort: this.lastEffort || this.config.effort } : {}),
        ...(configPending
          ? { configPending: true as const }
          : this.prepareHookSnapshot
          ? {
              codexHookProtocol: 1 as const,
              hookSyncFailed: this.hookSyncFailed,
            }
          : {}),
        noSpawnOnNotFound: true,
        token: this.config.token,
        conversationId: this.conversationId,
        cwd: this.config.cwd,
        cols: 120,
        rows: 40,
        protocolVersion: CLIENT_STREAM_PROTOCOL,
        history: { mode: 'paged', ...(cursor ? { cursor } : {}) },
        ...(basePrompt ? { basePrompt } : {}),
        ...(transcriptMirrorDir ? { transcriptMirrorDir } : {}),
        ...(externalTools.length > 0 ? { externalTools } : {}),
        ...(host ? { host } : {}),
        // Hint only: the server resumes a chat on the engine of its transcript.
        ...(this.engine ? { engine: this.engine } : {}),
      })
    } else {
      // A fresh session starts on the server default: bring back this chat's
      // choice as a launch argument. Never a live `/model` afterwards: the CLI
      // saves that as the user's default model.
      const model = this.chosenModel ?? this.pendingModel
      // A pick that found no socket rides this launch (it is chosenModel).
      this.unsentPick = null
      this.sendRaw({
        type: 'session:create',
        workspacePermission: this.permissionMode,
        ...(model ? { model } : {}),
        ...(this.lastEffort || this.config.effort ? { effort: this.lastEffort || this.config.effort } : {}),
        ...(this.prepareHookSnapshot
          ? {
              codexHookProtocol: 1 as const,
              hookSyncFailed: this.hookSyncFailed,
            }
          : {}),
        token: this.config.token,
        cwd: this.config.cwd,
        cols: 120,
        rows: 40,
        protocolVersion: CLIENT_STREAM_PROTOCOL,
        history: { mode: 'paged' },
        ...(basePrompt ? { basePrompt } : {}),
        ...(transcriptMirrorDir ? { transcriptMirrorDir } : {}),
        ...(externalTools.length > 0 ? { externalTools } : {}),
        ...(host ? { host } : {}),
        ...(this.engine ? { engine: this.engine } : {}),
      })
    }
    this.armEstablishTimer()
  }

  /** A `configPending` resume on this socket: the hook upload result, and
   *  whether the server holds the CLI for it (`session:created` + `cliPending`).
   *  A server that started the CLI at once (live reattach, older server) gets
   *  nothing: the upload still lands for the next start. */
  private configWait: {
    sock: WebSocket
    held?: boolean
    result?: { hookSyncFailed: boolean; codexHookProtocol: 1 }
  } | null = null

  private awaitConfig(sock: WebSocket): void {
    const wait: NonNullable<ConnectionManager['configWait']> = { sock }
    this.configWait = wait
    void this.prepareHookSnapshot!()
      .catch(() => false)
      .then((ready) => {
        if (this.configWait !== wait) return
        this.hookSyncFailed = !ready
        wait.result = { hookSyncFailed: !ready, codexHookProtocol: 1 }
        this.sendConfigReady()
      })
  }

  private sendConfigReady(): void {
    const wait = this.configWait
    if (!wait?.held || !wait.result) return
    this.configWait = null
    if (this.ws !== wait.sock || wait.sock.readyState !== WebSocket.OPEN) return
    this.sendRaw({ type: 'session:config-ready', ...wait.result })
  }

  /** Watchdog for a socket that opened but never got its session confirmed.
   *  Tears the socket down (→ close → scheduleReconnect). Repeated failures
   *  while RESUMING keep the stored id — the next attempt resumes it again — and
   *  only offer the user a fresh conversation (INC-2026-0070). */
  private armEstablishTimer(): void {
    this.clearEstablishTimer()
    this.establishTimer = setTimeout(() => {
      this.establishTimer = null
      if (this.state.status === 'authenticated') return // already established
      this.establishFailures += 1
      this.logIdentity('establish-timeout', { count: this.establishFailures })
      if (this.conversationId && this.establishFailures >= MAX_RESUME_FAILURES_BEFORE_FRESH) {
        this.offerIdentityChoice('establish')
      }
      try {
        this.ws?.terminate()
      } catch {
        /* already gone */
      }
    }, SESSION_ESTABLISH_TIMEOUT_MS)
  }

  private clearEstablishTimer(): void {
    if (this.establishTimer) {
      clearTimeout(this.establishTimer)
      this.establishTimer = null
    }
  }

  /** session:created arrived — mark the moment so a fast following session:exit is
   *  recognisable as a ghost-resume blink. */
  private noteSessionCreated(): void {
    this.lastSessionCreatedAt = Date.now()
  }

  /** session:exit arrived — if this session authenticated then died within
   *  RESUME_LOOP_ALIVE_MS while RESUMING, it's a ghost-resume loop the establish
   *  watchdog can't see (it authenticated). Count it; after enough, PARK the
   *  reconnect loop and let the user choose between retrying the stored
   *  conversation and starting a new one — never drop the id silently
   *  (INC-2026-0070). A session that lived longer resets the counter. */
  private noteSessionExit(): void {
    const alive = this.lastSessionCreatedAt > 0 ? Date.now() - this.lastSessionCreatedAt : Infinity
    if (this.conversationId && alive < RESUME_LOOP_ALIVE_MS) {
      this.rapidResumeExits += 1
      this.logIdentity('rapid-exit', { count: this.rapidResumeExits })
      if (this.rapidResumeExits >= MAX_RESUME_FAILURES_BEFORE_FRESH) {
        this.rapidResumeExits = 0
        this.resumeParked = true
        this.logIdentity('resume-parked', { reason: 'rapid-exit' })
        this.cancelReconnect() // an earlier exit's pending retry must not slip past the park
        this.offerIdentityChoice('rapid-exit')
      }
    } else {
      this.rapidResumeExits = 0 // a session that ran a while → not a resume loop
    }
  }

  /** The server could not find the stored conversation. Keep the stored id (a recreated container may simply
   *  be missing its volume, and the next resume can succeed), stop mirroring
   *  into the stored conversation's local copy, and let the user decide. */
  private noteResumeNotFound(): void {
    this.rapidResumeExits = 0
    this.identityHold = { pendingId: null }
    this.logIdentity('resume-not-found', { reason: 'not-found' })
    // The new session's records must not land in the stored conversation's
    // mirror file. close(), not reset(): the local copy of the stored
    // conversation stays intact for a later successful resume.
    if (this.mirror) void this.mirror.close()
    this.mirror = null
    this.mirrorHead = null
    this.clearEstablishTimer()
    this.cancelReconnect()
    this.resumeParked = true
    this.setState({
      status: 'error',
      resumeNotFound: true,
      error:
        'This conversation was not found on the Bridge server. Choose Retry or Start new conversation to continue.',
    })
  }

  /** A session:created that resumed (or freshly created) as requested. */
  private noteIdentityConfirmed(): void {
    if (this.pendingNewConversation) {
      this.conversationId = null
      if (this.mirror) void this.mirror.close()
      this.mirror = null
      this.mirrorHead = null
      ConnectionManager.onConversationId?.(this.tabId, null)
      this.window.webContents.send('jsonl-status', this.tabId, {
        status: 'searching',
        compacted: true,
      })
      this.window.webContents.send('bridge:console-reset', this.tabId)
      this.pendingNewConversation = false
    }
    if (this.identityHold?.pendingId) {
      // The fresh conversation that ran while held is no longer in this tab.
      this.logIdentity('hold', { next: null, reason: 'confirmed' })
    }
    this.identityHold = null
    this.resumeParked = false
    this.endIdentityEpisode()
  }

  /** The server reported conversation `id` for this tab's live session. Returns
   *  whether the tab adopted it (and so whether listeners should persist it). */
  private adoptConversationId(id: string): boolean {
    if (this.identityHold) {
      this.identityHold.pendingId = id
      this.logIdentity('hold', { next: id, reason: 'not-found' })
      try {
        ConnectionManager.onDetachedConversation?.(this.tabId, id)
      } catch {
        /* history only */
      }
      return false
    }
    const previous = this.conversationId
    this.logIdentity('adopt', {
      next: id,
      reason: !previous ? 'discovered' : previous === id ? 'confirmed' : 'changed',
    })
    // A DIFFERENT conversation (compact chain, explicit new conversation) must
    // not keep writing into the OLD conversation's mirror file — that corrupted
    // A.jsonl with B's transcript and left B with no mirror at all.
    if (previous && previous !== id) {
      if (this.mirror) void this.mirror.close()
      this.mirror = null
      this.mirrorHead = null
      this.cachedJsonlEntries = []
      this.cachedSubagentEntries.clear()
      this.cachedJsonlStatus = null
      this.cachedStreamingEntry = null
      this.lastSegmentIndex = null
      this.batcher.clear()
      // An initially empty transcript may never emit a compacted status.
      // Identity adoption is itself the boundary, before deferred B records.
      this.window.webContents.send('jsonl-status', this.tabId, {
        status: 'searching',
        compacted: true,
      })
    }
    this.conversationId = id
    this.ensureMirror()
    return true
  }

  private resumeNoticeOwner(): string {
    return tabConditionOwner(this.tabId, 'resume')
  }

  /** The resume episode is over (resumed, or the user chose): its notice goes. */
  private endIdentityEpisode(): void {
    this.identityNoticeShown = false
    closeOwnedNotices(this.resumeNoticeOwner())
  }

  /** Offer the user an explicit way out instead of silently rebinding the tab.
   *  Non-blocking: auto-reconnect (unless parked) keeps resuming meanwhile. */
  private offerIdentityChoice(reason: 'establish' | 'rapid-exit'): void {
    if (this.identityNoticeShown) return
    this.identityNoticeShown = true
    this.logIdentity('notice', { reason })
    const NEW = 'Start new conversation'
    const RETRY = 'Retry'
    const message =
      reason === 'rapid-exit'
        ? 'Resuming this conversation keeps failing. The tab stays linked to it; reconnect is paused until you choose.'
        : 'Still trying to resume this conversation after a server restart. The tab stays linked to it.'
    const items = reason === 'establish' ? [NEW] : [NEW, RETRY]
    let shown: Thenable<string | undefined> | undefined
    try {
      // Owned by this tab's resume episode: it closes when the resume succeeds,
      // when the user decides in the tab itself, or with the tab.
      shown = showOwnedNotice(this.resumeNoticeOwner(), 'warning', message, items)
    } catch {
      shown = undefined
    }
    void Promise.resolve(shown).then(
      (choice) => {
        if (choice === NEW) this.chooseNewConversation()
        else if (choice === RETRY) this.retryStoredConversation()
      },
      () => {
        /* notice dismissed */
      },
    )
  }

  /** Explicit user choice: bind this tab to a new conversation. */
  chooseNewConversation(): void {
    if (this.pendingNewConversation) return
    this.logIdentity('user-new')
    this.pendingNewConversation = true
    this.resumeParked = false
    this.heldRefusal = null
    this.endIdentityEpisode()
    this.establishFailures = 0
    this.rapidResumeExits = 0
    this.reconnectAttempt = 0
    this.cancelReconnect()
    if (this.ws?.readyState === WebSocket.OPEN) void this.startSession(this.ws)
    else this.reconnectNow()
  }

  /** Explicit user choice: resume the stored conversation again. */
  retryStoredConversation(): void {
    this.logIdentity('user-retry')
    this.pendingNewConversation = false
    this.resumeParked = false
    this.endIdentityEpisode()
    this.establishFailures = 0
    this.rapidResumeExits = 0
    this.reconnectAttempt = 0
    this.reconnectNow()
  }

  private reconnectNow(): void {
    if (this.intentionalDisconnect) return
    this.heldRefusal = null
    this.cancelReconnect()
    if (this.ws) {
      // close → scheduleReconnect → startSession with the current identity.
      try {
        this.ws.terminate()
      } catch {
        /* already gone */
      }
      return
    }
    this.connect()
  }

  /** Arm the stability-gated backoff reset: only zero reconnectAttempt after the
   *  connection has stayed up STABLE_RESET_MS. Cleared on close, so a socket that
   *  drops before then keeps the escalating backoff (no fast reconnect blink). */
  private armStabilityReset(): void {
    this.clearStabilityTimer()
    this.stabilityTimer = setTimeout(() => {
      this.stabilityTimer = null
      this.reconnectAttempt = 0
    }, STABLE_RESET_MS)
  }

  private clearStabilityTimer(): void {
    if (this.stabilityTimer) {
      clearTimeout(this.stabilityTimer)
      this.stabilityTimer = null
    }
  }

  private announceExecutor(): void {
    if (this.hibernating || this.executorAnnouncement || this.state.status !== 'authenticated' || !this.mcpSessionId || !this.mcpTaskOwner)
      return
    const sessionId = this.mcpSessionId
    const socket = this.ws
    const owner = this.mcpTaskOwner
    this.executorAnnouncement = Promise.resolve()
      .then(() => this.taskExecutor.id())
      .then(async (executorId) => {
        if (this.ws === socket && this.mcpSessionId === sessionId && this.state.status === 'authenticated') {
          this.send({ type: 'mcp:executor-ready', executorId })
          await this.taskExecutor.reconcile({
            owner,
            sessionId,
            current: () =>
              this.ws === socket &&
              this.mcpSessionId === sessionId &&
              this.mcpTaskOwner === owner &&
              this.state.status === 'authenticated',
            send: (frame) => this.send(frame),
            deliver: (outcome) => this.mcpResults.deliver(sessionId, outcome),
          })
        }
      })
      .catch((error) => {
        console.warn('[Bridge] MCP executor journal unavailable; heartbeat will retry', error)
        this.reportMcpDeliveryFailure()
      })
      .finally(() => {
        this.executorAnnouncement = undefined
      })
  }

  private startHeartbeat(): void {
    this.stopHeartbeat()
    this.lastHeartbeatAt = Date.now()
    this.heartbeatTimer = setInterval(() => {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return
      this.announceExecutor()
      const elapsed = Date.now() - this.lastHeartbeatAt
      if (elapsed > 30_000) {
        // Two server-side ping cycles missed — socket is dead. Pull the plug
        // ourselves so 'close' fires and the existing reconnect logic kicks
        // in (otherwise we'd sit in OPEN-state purgatory).
        try {
          this.ws.terminate()
        } catch {
          /* ignore */
        }
        return
      }
      // Spontaneous ping from the client side too — server may have suspended
      // its ping timer (idle path) but the OS still routes pings/pongs that
      // prove liveness. Cheap insurance.
      try {
        this.ws.ping()
      } catch {
        /* ignore */
      }
    }, 15_000)
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
  }

  /**
   * Manual Reconnect: if a live session is still open, hand off its queued
   * submissions cleanly before opening the replacement session so queued
   * messages survive instead of being dropped.
   */
  reconnect(): void {
    if (this.disposed) return
    if (this.handoffWait) {
      this.reconnectAfterHandoff = true
      return
    }
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.reconnectAfterHandoff = true
      this.disconnectForRebind()
      return
    }
    this.connect()
  }

  /**
   * Intentionally disconnect. Cancels any pending reconnect.
   *
   * `endSession: true` (explicit user Disconnect / tab close) also tells the
   * server to destroy the session NOW. Without it — including the internal
   * call from connect() — the server only detaches and keeps the CLI alive
   * for its reattach grace window, so a quick reconnect resumes the same
   * process instead of killing + respawning on the same JSONL.
   */
  disconnectForRebind(): void {
    if (this.handoffWait) return
    this.intentionalDisconnect = true
    this.hibernating = false
    this.cancelReconnect()
    if (this.ws?.readyState !== WebSocket.OPEN) {
      this.submissions.end([], false)
      this.disconnect({ endSession: true })
      return
    }
    const finish = (transferable?: string[]) => {
      if (!this.handoffWait) return
      this.handoffWait = undefined
      this.submissions.end(transferable ?? [], transferable !== undefined)
      // The server acknowledged the session's closing phase.
      this.disconnect({ endSession: true, linger: false })
      const reconnect = this.reconnectAfterHandoff
      this.reconnectAfterHandoff = false
      if (reconnect) this.connect()
    }
    this.handoffWait = { sessionId: this.state.sessionId, finish }
    try {
      this.ws.send(JSON.stringify({ type: 'session:end', handoff: true }))
    } catch {
      finish()
    }
  }

  disconnect(opts: { endSession?: boolean; linger?: boolean } = {}): void {
    const terminal = opts.endSession || this.disposed
    let waitingForClose = false
    this.intentionalDisconnect = true
    this.hibernating = false
    this.cancelReconnect()
    this.stopHeartbeat()
    this.clearEstablishTimer()
    this.clearStabilityTimer()

    if (this.ws && opts.endSession && this.ws.readyState === WebSocket.OPEN) {
      let sent = true
      try {
        this.ws.send(JSON.stringify({ type: 'session:end' }))
      } catch {
        sent = false
      }
      // Continue the relay until the server acknowledges all SessionEnd work.
      if (sent && this.sessionEndProtocol && opts.linger !== false) {
        const ctx = this.mcpCallCtx()
        const mirror = this.mirror
        const mirrorHead = this.mirrorHead
        waitingForClose = true
        waitForSessionClosed(this.ws, (msg, send) => runHookExecute({ ...ctx, send }, msg),
          (msg) => {
            const entry = msg as { type?: string; entries?: { _pos?: number; uuid?: string }[] }
            if (entry.type === 'jsonl:entries' && entry.entries && mirrorHead) void mirror?.append(entry.entries, mirrorHead)
          }, () => { if (terminal) void mirror?.close() })
        this.ws = null
      }
    }
    if (this.ws) {
      // Remove listeners to avoid triggering reconnect on close
      this.ws.removeAllListeners()
      // close() на CONNECTING-сокете эмитит 'error' («WebSocket was closed
      // before the connection was established»); после removeAllListeners его
      // некому ловить — uncaughtException и тост «Extension crashed» на
      // старте приложения (гонка тёплого пула). Глушим осознанно.
      this.ws.on('error', () => {
        /* teardown: сокет и так закрываем */
      })
      if (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING) {
        this.ws.close()
      }
      this.ws = null
    }

    // Flush any in-flight JSONL batches so the renderer doesn't miss the
    // final entries.
    this.batcher.flushMain()
    this.batcher.flushSubagent()

    // Close the mirror's write stream when the session is truly ending (tab
    // close / free-from-memory) — a transient disconnect keeps it so the reopened
    // socket keeps appending. Without this, its file descriptor leaked for every
    // opened-then-closed tab over a long app session.
    if (terminal && !waitingForClose) void this.mirror?.close()
    // Висящий idle-debounce умирает вместе с сессией: иначе тост «Session
    // finished» стрелял для уже закрытого таба (аудит #70 C14).
    if (terminal) this.idleTracker.dispose()

    this.mcpResults.detach()
    if (terminal) {
      disposeBackgroundShells(this.tabId)
      this.mcpResults.dispose()
      this.mcpSessionId = null
      this.recentMcpCalls.clear()
      for (const id of this.pendingMcpCalls.keys()) this.abandonMcpCall(id)
    }
    // reconnectAttempt здесь НЕ сбрасывается: connect() при живом сокете
    // зовёт disconnect(), и сброс превращал backoff в вечный 1-секундный
    // цикл при «CLI умирает сразу после спавна». Сброс делают stability-
    // таймер (armStabilityReset) и явный пользовательский disconnect
    // (endSession).
    if (opts.endSession) this.reconnectAttempt = 0
    this.setState({ status: 'disconnected' })
  }

  /** Final host teardown: cancel local work without ending the server's CLI. */
  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    // Certainly not sent: given back (the host files the refusal and the
    // chat's draft before it closes), never left to read as uncertain.
    for (const held of this.outbox.take()) this.returnToComposer(held.id, held.text, CLOSED_WARNING, held.original)
    this.handoffWait?.finish()
    this.download.dispose()
    this.commands.dispose()
    this.disconnect()
  }

  /** Returns current connection state. Maps ExtendedConnectionState to
   *  ConnectionState for IPC compatibility. */
  getState(): ConnectionState {
    return toRendererConnectionState(
      this.state,
      this.stateAuthority,
      this.stateAuthorityGeneration,
      this.stateAuthoritySequence,
      this.stateRevision,
    )
  }

  /** Returns internal extended state (includes 'authenticated'). */
  getExtendedState(): ExtendedConnectionState {
    return { ...this.state }
  }

  /** False when the input could not be handed to an open session socket. */
  sendInput(data: string): boolean {
    return this.trySend({ type: 'session:input', data })
  }
  /** Take refused drafts (all, or these ids) to put back into a composer.
   *  Each is handed out once. */
  claimRestores(ids?: readonly string[]): RefusalRestore[] {
    return this.restores.claim(ids)
  }

  /** A refused draft its chat's input could not take back: kept here whole
   *  until a view claims it (the Put back of the notice). */
  keepRestore(id: string, draft: RefusalRestore['draft']): void {
    this.restores.note(id, { draft, unrestored: [] })
  }

  /** Stop: abort the in-flight upstream stream on the server AND SIGINT the CLI. */
  interruptSession(): void {
    this.send({ type: 'session:interrupt' })
  }

  /** Escape: stop the turn and take back every message no engine has taken
   *  yet. What waits here for the chat to reconnect never reached the server:
   *  it comes back from here; the server returns what it holds itself. */
  escapeSession(): void {
    for (const held of this.outbox.take()) this.returnToComposer(held.id, held.text, RETURNED_BY_ESCAPE, held.original)
    this.send({ type: 'session:interrupt', returnQueue: true })
  }
  /** The user is typing in a chat the server put to sleep: start its CLI. */
  warmSession(): void {
    this.send({ type: 'session:warm' })
  }

  /** Submit a full user message — server wraps it in bracketed paste and
   *  times the Enter via a quiet-window gate. Replaces the renderer's manual
   *  paste+retry dance. */
  submitText(text: string, submissionId?: string, original?: unknown): void {
    // No message waits for, or is refused by, component publication (main's
    // contract for every engine). Expansion uses the server's current snapshot;
    // a slash message only refreshes it in the background for later commands.
    if (/^\s*\//.test(text)) this.refreshComponentsInBackground()
    this.submitTextNow(text, submissionId, original)
  }

  private refreshComponentsInBackground(): void {
    const config = this.config
    void refreshComponents(config.serverUrl, config.token, config.cwd).catch((error) =>
      console.warn(`[sync] Background component publication failed: ${error instanceof Error ? error.message : String(error)}`),
    )
  }

  private submitTextNow(text: string, submissionId?: string, original?: unknown): void {
    if (this.disposed) return
    // An OPEN transport alone does not identify the destination CLI. Never
    // retain a new prompt across resume/identity recovery or session handoff.
    const reject = (): void =>
      this.returnToComposer(
        submissionId ?? randomUUID(),
        text,
        'Message not sent: the chat is reconnecting. Your text was returned to the composer.',
        original,
      )
    if (this.identityHold || this.handoffWait) {
      reject()
      return
    }
    if (this.state.status !== 'authenticated' || this.ws?.readyState !== WebSocket.OPEN) {
      // The chat's own conversation is reconnecting (server restart, network):
      // the message waits for it, visibly, and goes out once it is back.
      const conversationId = this.conversationId
      if (
        submissionId &&
        conversationId &&
        !this.pendingNewConversation &&
        !this.resumeParked &&
        !this.intentionalDisconnect
      ) {
        this.outbox.hold({ id: submissionId, text, conversationId, original })
        return
      }
      reject()
      return
    }
    try {
      this.ws.send(
        JSON.stringify({
          type: 'session:submitText',
          data: text,
          submissionId,
          ...(original === undefined ? {} : { submissionContext: { original } }),
        }),
      )
    } catch {
      reject()
      return
    }
    if (submissionId) this.submissions.remember(submissionId, text, original)
  }

  /** Refuse a prompt: its draft waits for a composer to claim it, and the
   *  webview says why. */
  private returnToComposer(id: string, text: string, warning: string, original?: unknown): void {
    this.restores.note(id, draftOf(original) ?? { draft: { text, attachments: [] }, unrestored: [] })
    const update: SubmissionUpdate = {
      id,
      text,
      state: 'cancelled',
      rejected: true,
      cancelable: false,
      retryable: false,
      warning,
    }
    this.submissions.receive(update)
    this.window.webContents.send('session:submission', this.tabId, update)
  }

  /** The chat is back: send what waited for it, in order, into the same conversation only. */
  private flushOutbox(): void {
    for (const held of this.outbox.take()) {
      if (!this.identityHold && this.conversationId === held.conversationId) {
        this.submitText(held.text, held.id, held.original)
        if (held.action) this.submissionAction(held.id, held.action)
      } else this.returnToComposer(held.id, held.text, CHANGED_WARNING, held.original)
    }
  }

  submissionAction(
    id: string,
    action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss',
    dialogEpoch?: string,
  ): void {
    if (this.outbox.has(id)) {
      if (action === 'steer') this.outbox.steer(id)
      // Send now / interrupt cannot run before the chat is back; it is sent then anyway.
      const held = action === 'cancel' ? this.outbox.cancel(id) : undefined
      if (held)
        this.window.webContents.send('session:submission', this.tabId, {
          id,
          text: held.text,
          state: 'cancelled',
          cancelable: false,
        })
      return
    }
    if (
      action !== 'close-dialog' &&
      action !== 'dismiss' &&
      this.submissions.action(id, action, this.state.status === 'authenticated', (text, id, original) =>
        this.submitText(text, id, original),
      )
    )
      return
    this.send({
      type: 'session:submission-action',
      id,
      action,
      ...(dialogEpoch ? { dialogEpoch } : {}),
    })
  }

  resize(cols: number, rows: number): void {
    this.send({ type: 'session:resize', cols, rows })
  }

  /** `view` has drawn this console up to `mark`; null: it no longer draws it. */
  terminalDrawn(view: unknown, mark: unknown): void {
    if (mark === null) this.drawnRelay.forget(view)
    else this.drawnRelay.drawn(view, mark)
  }

  /** Respond to a permission request from the renderer. */
  respondPermission(requestId: string, decision: PermissionDecision): void {
    const resolve = this.pendingPermissions.get(requestId)
    if (resolve) {
      resolve(decision)
      this.pendingPermissions.delete(requestId)
    }
    // handleMcpCall() sends mcp:denied if !allowed, mcp:response if allowed
  }

  /** Whether this tab still waits for the person's decision on the request. */
  hasPendingPermission(requestId: string): boolean {
    return this.pendingPermissions.has(requestId)
  }

  /** Владеет ли ЭТО соединение ожидающим MCP-вызовом (адресация ответа
   *  вместо броадкаста во все табы — аудит #70 C15). */
  hasPendingMcp(requestId: string): boolean {
    return this.pendingMcpCalls.has(requestId)
  }

  /** Send an MCP tool result back to the server. */
  respondMcp(requestId: string, result: unknown): void {
    void this.deliverMcpResult({ type: 'mcp:response', requestId, result })
  }

  /** Send a denial through the same acknowledged delivery path as results. */
  denyMcp(requestId: string, reason: string): void {
    void this.deliverMcpResult({ type: 'mcp:denied', requestId, reason })
  }

  /** A server session that ended cannot acknowledge its pending calls. */
  private abandonMcpCall(requestId: string): void {
    const call = this.pendingMcpCalls.get(requestId)
    if (!call) return
    call.controller?.abort()
    this.pendingPermissions.get(requestId)?.('cancelled')
    // The executor must still save the actual outcome after its process exits.
    if (call.executorId) return
    this.pendingMcpCalls.delete(requestId)
    this.window.webContents.send('mcp-activity', this.tabId, {
      requestId,
      toolName: call.toolName,
      input: call.input,
      timestamp: Date.now(),
      status: 'denied',
      result: 'MCP call cancelled: session ended',
    })
  }

  private reportMcpDeliveryFailure(): void {
    void showOwnedNotice(
      tabConditionOwner(this.tabId, 'mcp-delivery'),
      'warning',
      'Bridge did not acknowledge a tool result. Delivery stopped; the session may still be waiting. Check the session and tool outcome before continuing.',
    )
  }

  private async deliverMcpResult(
    outcome: Extract<ClientMessage, { type: 'mcp:response' | 'mcp:denied' }>,
  ): Promise<void> {
    const call = this.pendingMcpCalls.get(outcome.requestId)
    if (!call) return
    try {
      outcome = await this.queueMcpResult(outcome)
      if (this.pendingMcpCalls.get(outcome.requestId) !== call) return
      this.window.webContents.send('mcp-activity', this.tabId, {
        requestId: outcome.requestId,
        toolName: '',
        input: {},
        timestamp: Date.now(),
        status: outcome.type === 'mcp:denied' ? 'denied' : 'completed',
        result: outcome.type === 'mcp:response' ? outcome.result : outcome.reason,
      })
    } catch (error) {
      if (this.pendingMcpCalls.get(outcome.requestId) !== call) return
      this.reportMcpDeliveryFailure()
      this.window.webContents.send('mcp-activity', this.tabId, {
        requestId: outcome.requestId,
        toolName: '',
        input: {},
        timestamp: Date.now(),
        status: 'denied',
        result: `Delivery failed: ${String(error)}`,
      })
    } finally {
      if (this.pendingMcpCalls.get(outcome.requestId) === call) this.pendingMcpCalls.delete(outcome.requestId)
    }
  }

  private executor?: McpTaskExecutor
  private get taskExecutor(): McpTaskExecutor {
    return (this.executor ??= new McpTaskExecutor(mcpExecutorJournal()))
  }

  private async queueMcpResult(
    outcome: Extract<ClientMessage, { type: 'mcp:response' | 'mcp:denied' }>,
  ): Promise<typeof outcome> {
    const call = this.pendingMcpCalls.get(outcome.requestId)
    // Cold native resume reads attachments before a server session exists.
    // This request belongs to this socket, never to the task outbox.
    if (call?.preparation && call.toolName === 'Read' && !call.executorId) {
      if (!this.ws || this.ws.readyState !== 1) throw new Error('Workspace disconnected during resume')
      this.ws.send(JSON.stringify(outcome))
      return outcome
    }
    outcome = {
      ...outcome,
      taskOwner: call?.taskOwner,
      executorId: call?.executorId,
    }
    if (outcome.executorId) outcome = await this.taskExecutor.complete(outcome)
    if (outcome.executorId && (!this.mcpSessionId || outcome.taskOwner !== this.mcpTaskOwner)) return outcome
    if (!this.mcpSessionId) throw new Error('MCP server session ended')
    return this.mcpResults.deliver(this.mcpSessionId, outcome)
  }

  /** Replay all cached JSONL entries/status/subagent data to the renderer.
   *  Called after renderer reload (HMR or manual page refresh). */
  /** Paint the chat from the LOCAL copy, before the network is involved at all.
   *
   *  Measured on a real session: 85MB / 30 971 records took 15-20s to pull from
   *  the server, against 286ms to read the same bytes from disk. The chat only
   *  needs its tail to paint, which is a fraction of that again.
   *
   *  Returns how many records were served, so the caller can tell whether it
   *  still owes the renderer a full replay. Zero means the mirror was empty,
   *  unreadable, or belongs to a file the server has since rewritten — every
   *  one of which falls back to the network path unchanged. */
  async replayFromMirror(
    maxRecords = MIRROR_PAINT_RECORDS,
    to?: (channel: string, ...args: unknown[]) => void,
  ): Promise<number> {
    const conversationId = this.conversationId
    const cursor = await this.getMirrorCursor()
    if (!cursor || this.memoryReaches(cursor.pos)) return 0
    const records = await this.readMirrorTail(maxRecords)
    if (conversationId !== this.conversationId || this.memoryReaches(cursor.pos)) return 0
    if (records.length === 0) return 0
    // Straight to the renderer, not through the batcher: these are already
    // ordered and bounded, and the point is to be on screen immediately.
    if (to) to('jsonl-entries', this.tabId, records)
    else this.window.webContents.send('jsonl-entries', this.tabId, records)
    return records.length
  }

  /** Memory replaces the local copy only when it holds chat rows from inside
   *  it (a full page: the copy adds nothing). A resume from the copy brings
   *  only what came after it, often just bookkeeping rows a resumed CLI wrote
   *  (another window opened the chat); taking that for the chat painted it
   *  empty. Rows without a position are live, newer than any copy. */
  private memoryReaches(copyEnd: number): boolean {
    return this.cachedJsonlEntries.some((entry: { _pos?: unknown }) =>
      isChatStoredEntry(entry as { type?: unknown }) && typeof entry._pos === 'number' && entry._pos < copyEnd)
  }

  /** Read the authoritative cache without broadcasting a replay to other views.
   * Serialization by the caller detaches the disposable renderer projection. */
  getViewSnapshot(maxRecords = 200): {
    entries: any[]
    streaming: any
    status: any
    subagents: { agentName: string; agentId: string; entries: any[] }[]
    boundaries: { boundaries: { ts: string }[]; counts: number[] } | null
  } {
    const count = Math.max(1, Math.min(REPLAY_TAIL_MAX, maxRecords))
    return {
      entries: [...newestInFileOrder(this.cachedJsonlEntries.filter(isChatStoredEntry), count), ...this.permissionNotice()],
      streaming: this.cachedStreamingEntry,
      subagents: [...this.cachedSubagentEntries].map(([key, slot]) => ({
        ...slot,
        agentId: slot.agentId ?? key,
        entries: slot.entries.slice(-count),
      })),
      boundaries: this.lastSegmentIndex,
      status: this.cachedJsonlStatus ?? {
        status: 'watching',
        replayComplete: this.state.status !== 'authenticated',
      },
    }
  }

  /** `mirrorPainted`: the caller has just painted this tab from its local
   *  mirror, so the renderer already shows the chat's history. */
  replayJsonlToRenderer(opts: { mirrorPainted?: boolean; to?: (channel: string, ...args: unknown[]) => void } = {}): void {
    // `to`: one view catching up after it was hidden (BridgeHost.catchUp);
    // without it the replay goes to every view.
    const send = opts.to ?? ((channel: string, ...args: unknown[]) => this.window.webContents.send(channel, ...args))
    this.submissions.replay()
    this.requestedSegment = null
    // Flush any in-flight IPC batches FIRST. Otherwise the renderer sees the
    // stale cache first and a 50ms-later batch with overlapping entries
    // second, which confuses dedup + scroll-pinning.
    this.batcher.flushMain()
    this.batcher.flushSubagent()

    if (!this.cachedJsonlStatus && this.cachedJsonlEntries.length === 0) {
      // A tab with no conversation has no history anywhere: the first message
      // creates it. A restored chat that never had a message is that tab — it
      // stays offline until the user types, so no server will ever complete its
      // replay, and staying silent let the viewer's give-up watchdog declare
      // "History not loaded" over what is simply an empty chat.
      if (!this.conversationId && this.state.status !== 'authenticated') {
        send('jsonl-status', this.tabId, { status: 'watching', replayComplete: true })
      } else if (this.conversationId && this.state.status === 'disconnected' && !opts.mirrorPainted) {
        // The history exists, but only on the server, and this tab is offline
        // on purpose (a restored chat connects when the user acts). Nothing will
        // arrive by itself, so say so: the viewer shows that state with the act
        // that loads it, instead of timing out into a Retry that cannot work.
        // Not a completion: the real replay still comes when the tab connects,
        // and a completion here would let its history read as live.
        send('jsonl-status', this.tabId, { status: 'offline', historyOffline: true })
      }
      // A replacement child has not received authoritative history yet. Closing
      // an empty synthetic replay here would erase the retained Agents snapshot.
      return
    }

    // Reset the renderer's live flag so it re-enters replay mode. Without
    // this, a tab that previously saw `replayComplete` would treat the
    // cached historical entries below as live, resurrecting dead agents/teams
    // in the sidebar. The cached replayComplete is re-sent at the end, so
    // the renderer transitions back to live after all replay entries are
    // parsed.
    send('jsonl-status', this.tabId, {
      status: 'watching',
      replayComplete: false,
    })

    // Everything after the entries must run as the drain's CONTINUATION, not on
    // the next line: the transcript now leaves in bounded, yielding chunks, so a
    // trailing send issued here would overtake the chunks still in flight and
    // the renderer would see `replayComplete` before the history it completes.
    const tail = (): void => {
      for (const [cacheKey, slot] of this.cachedSubagentEntries) {
        if (slot.entries.length > 0) {
          send(
            'jsonl-subagent-entries',
            this.tabId,
            slot.agentName,
            slot.entries,
            slot.agentId ?? cacheKey,
          )
        }
      }
      // Replay actual cached status LAST so replayComplete transition happens
      // after all historical entries have been processed.
      if (this.cachedJsonlStatus) {
        send('jsonl-status', this.tabId, this.cachedJsonlStatus)
      } else if (this.state.status !== 'authenticated') {
        // Warm-prefill без единого серверного replayComplete (аудит #70 C12):
        // кэша статуса нет, и рендерер застревал в replay-mode (флаг live
        // сброшен выше и никем не возвращался). Зеркало показано целиком —
        // закрываем реплей синтетически; активация таба прогонит настоящий
        // цикл false→true заново. У АУТЕНТИФИЦИРОВАННОГО соединения статуса
        // может не быть лишь при реплее В ПОЛЁТЕ — там закрывать нельзя
        // (исторические записи прочитались бы как live).
        send('jsonl-status', this.tabId, {
          status: 'watching',
          replayComplete: true,
        })
      }
      if (ConnectionManager.lastTree) {
        send('tree-update', ConnectionManager.lastTree)
      }
      // Re-emit the in-flight streaming stub LAST (after historical entries +
      // replayComplete), so a webview that reloaded mid-turn re-shows the partial
      // assistant bubble and keeps animating from the live deltas that follow.
      // Harmless if the turn already finalized: the client drops it once the
      // canonical entry with the same message.id is present.
      if (this.cachedStreamingEntry) {
        send('streaming-entry', this.tabId, this.cachedStreamingEntry)
      }
    }

    // The whole transcript used to go out in ONE ipc here, bypassing the
    // batcher's 150-entry cap — the only jsonl-entries send that did. On a real
    // session that is a 46MB frame (191ms of JSON.parse in the renderer alone);
    // at the 20k cache cap ≈169MB / ≈985ms of serialization in a single
    // uninterruptible task. The prod freeze logs match it exactly:
    // lastCh=kamin:webview:post, counts=[] (the renderer processed NOTHING — one
    // long task, not a flood), heap spiking to ~105MB over a 27MB baseline.
    // Replay only the NEWEST REPLAY_TAIL_MAX of the cache, not the whole (up to
    // 20k) history. The renderer holds a windowed store; re-pushing 20k on every
    // reload was the freeze — 133 batches, each re-run through the renderer's
    // O(store) append pipeline over a store that grew to 20k (O(N²)). The older
    // pages come back from the disk mirror on scroll-up; overlap with the
    // mirror-first tail paint is deduped by uuid.
    //
    // "Newest" is by `_ord`, NOT array position: the historical replay streams
    // the current segment NEWEST-batch-first (emitRangeFromEnd), so the array's
    // FRONT is the recent tail and its END is the oldest — `.slice(-N)` would
    // grab the oldest N and could omit the current conversation entirely. `_ord`
    // is the server's file-order counter, so the largest `_ord`s are the newest.
    //
    // Only rows the chat keeps count toward the tail (chatReplayTail): a long run
    // of bookkeeping rows (cost-state, telemetry) at the end of the transcript
    // used to fill all REPLAY_TAIL_MAX slots, and a reload showed an empty chat.
    const toReplay = [...chatReplayTail(this.cachedJsonlEntries, REPLAY_TAIL_MAX), ...this.permissionNotice()]
    if (opts.to) {
      // The catch-up sink paces its own frames; the live batch is not involved.
      for (let at = 0; at < toReplay.length; at += REPLAY_FRAME_ENTRIES) send('jsonl-entries', this.tabId, toReplay.slice(at, at + REPLAY_FRAME_ENTRIES))
      tail()
    } else if (toReplay.length > 0) this.batcher.drainMainThen([...toReplay], tail)
    else tail()
  }

  /** Применения одного тула из полного кэша хоста — для инлайн-просмотра в
   *  панели Tools. Панельный стор держит только plan/todo-срез (OOM-диета),
   *  поэтому записи отдаёт хост по запросу: assistant-записи с tool_use этого
   *  тула + спаренные tool_result. Ограничено последними MAX парами. */
  toolUsageEntries(toolName: string, max = 60): unknown[] {
    const strip = (n: string): string => n.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '')
    const useIds = new Set<string>()
    const out: unknown[] = []
    for (const raw of this.cachedJsonlEntries) {
      const e = raw as { type?: string; message?: { content?: unknown } }
      const content = e.message?.content
      if (!Array.isArray(content)) continue
      if (e.type === 'assistant') {
        let hit = false
        for (const b of content as Array<{
          type?: string
          id?: string
          name?: unknown
        }>) {
          if (b?.type === 'tool_use' && typeof b.name === 'string' && strip(b.name) === toolName) {
            if (b.id) useIds.add(b.id)
            hit = true
          }
        }
        if (hit) out.push(raw)
      } else if (e.type === 'user') {
        for (const b of content as Array<{
          type?: string
          tool_use_id?: string
        }>) {
          if (b?.type === 'tool_result' && b.tool_use_id && useIds.has(b.tool_use_id)) {
            out.push(raw)
            break
          }
        }
      }
    }
    return out.slice(-max * 2)
  }

  /** Give the last usage snapshot to the pages again (after a reload). */
  resendUsage(to?: (channel: string, ...args: unknown[]) => void): void {
    if (!this.lastUsage) return
    try {
      if (to) to('session:usage', this.tabId, this.lastUsage)
      else this.window.webContents.send('session:usage', this.tabId, this.lastUsage)
    } catch {
      // No page to show it: the next replay brings it.
    }
  }

  /** The question ended without an answer from this chat: its card goes. */
  private settleHeldElicitation(requestId: string): void {
    // An answer from this chat settled it already.
    if (!this.pendingElicitations.delete(requestId)) return
    ConnectionManager.onElicitationResolved?.(this.tabId, requestId)
    try {
      this.window.webContents.send('elicitation-resolved', this.tabId, { requestId })
    } catch {
      // A detached view drops the card on its next catch-up.
    }
  }

  /** Send an elicitation response back to the server — only for a request
   *  this session asked ('unknown' otherwise). An answer the socket cannot
   *  carry now keeps the request open and offers its card again. */
  respondElicitation(
    requestId: string,
    action: 'accept' | 'deny' | 'dismiss',
    content?: Record<string, unknown>,
  ): 'answered' | 'unknown' | 'undelivered' {
    if (!this.pendingElicitations.has(requestId)) return 'unknown'
    if (!this.trySend({ type: 'elicitation:response', requestId, action, content })) {
      publishQuestionUndelivered(this.window, this.tabId, requestId, 'elicitation')
      return 'undelivered'
    }
    this.pendingElicitations.delete(requestId)
    ConnectionManager.onElicitationResolved?.(this.tabId, requestId)
    try {
      this.window.webContents.send('elicitation-resolved', this.tabId, { requestId })
    } catch {
      // A detached view reconciles its cards on the next workspace snapshot.
    }
    return 'answered'
  }

  /** Request effort level change (triggers PTY restart on server). */
  changeEffort(effort: string): void {
    this.send({ type: 'session:change-effort', effort })
  }

  /** Request model change (triggers PTY restart on server). A model of the
   *  other engine continues this chat on that engine (same tab, same
   *  conversation): the server stops this engine and starts the other one
   *  with the conversation so far. */
  changeModel(model: string, picked?: AgentEngine, shownTurn?: unknown): void {
    // Without a socket the request would be lost, and an engine switch would
    // change this tab's engine alone. Keep the last pick for the session.
    if (!this.canSend()) {
      this.unsentPick = { model, ...(picked ? { picked } : {}), ...(shownTurn === undefined ? {} : { shownTurn }) }
      return
    }
    // The selector names the engine of the model it lists: one id can be
    // offered by two engines (Antigravity lists Claude models too). Without
    // it, the model stays on the chat's own engine.
    const engine = picked ?? this.getEngine()
    if (engine !== this.getEngine()) {
      this.switchEngine(engine, model, shownTurn)
      return
    }
    this.chosenModel = model
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd)
    // A choice made while the chat restarts (a permission mode change) found no
    // open socket and was lost without a word: it now waits and is applied
    // when the server reports the chat again (noteSessionEngine).
    const sent = this.trySend({
      type: 'session:change-model',
      model,
      ...(basePrompt !== undefined ? { basePrompt } : {}),
    })
    this.unsentPick = sent ? null : { model }
  }

  /** The user's own model or engine pick that found no open socket (a dormant
   *  chat waking up, a restart). Unlike the tab's stored model, it is the
   *  user's act: it is applied once the chat is back. */
  private unsentPick: { model: string; picked?: AgentEngine; shownTurn?: unknown } | null = null

  /** Push updated standing instructions (Base Prompt) to a live session. */
  updateBasePrompt(): void {
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd)
    if (basePrompt === undefined || this.ws?.readyState !== WebSocket.OPEN) return
    this.send({ type: 'session:update-base-prompt', basePrompt })
  }

  /** Continue the chat on `engine`; session:restarted reports the result. */
  switchEngine(engine: AgentEngine, model: string, shownTurn?: unknown): void {
    this.switchUndo ??= {
      engine: this.config.engine,
      chosenModel: this.chosenModel,
    }
    this.chosenModel = model
    // A reconnect before the conversation is known creates the chat again:
    // on the engine it runs now.
    this.config = { ...this.config, engine }
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd)
    this.send({
      type: 'session:switch-engine',
      engine,
      model,
      ...(basePrompt !== undefined ? { basePrompt } : {}),
      ...(shownTurn === undefined ? {} : { shownTurn }),
    })
  }

  /** What a pending engine switch changed in the tab; a refusal restores it. */
  private switchUndo: {
    engine: AgentEngine | undefined
    chosenModel: string | null
  } | null = null

  /** The server reported the switch: done, or refused (the chat stays on its engine). */
  private settleEngineSwitch(ok: boolean): void {
    const undo = this.switchUndo
    this.switchUndo = null
    if (ok || !undo) return
    this.config = { ...this.config, engine: undo.engine }
    this.chosenModel = undo.chosenModel
  }

  /** The chat's agent: the tab's request until the server reports the real one. */
  getEngine(): AgentEngine {
    return this.engine ?? LEGACY_ENGINE
  }

  /** The registered engines as the server last described them (agent:preferences). */
  static engines: readonly AgentEngineInfo[] = KNOWN_ENGINES

  hasConsole(): boolean {
    const id = this.getEngine()
    return (
      (ConnectionManager.engines.find((info) => info.id === id)?.hasConsole ??
        KNOWN_ENGINES.find((info) => info.id === id)?.hasConsole) === true
    )
  }

  /** Where the chat's modes come from, by its engine's description. */
  private engineModes(): AgentEngineInfo['modes'] {
    const id = this.getEngine()
    return (
      (ConnectionManager.engines.find((info) => info.id === id) ?? KNOWN_ENGINES.find((info) => info.id === id))
        ?.modes ?? 'session'
    )
  }

  /** GPT model list + ChatGPT account state for the selector (reply: codex:models). */
  requestCodexModels(): void {
    this.send({ type: 'codex:models' })
  }

  /** An engine's model list from its server driver (reply: engine:models).
   *  False when this chat has no socket to ask on (a dormant chat); `hold`
   *  then keeps the request for the session this chat is attaching to. */
  requestEngineModels(engine: AgentEngine, preferences = false, hold = false): boolean {
    const sent = this.trySend({
      type: 'engine:models',
      engine,
      ...(preferences ? { preferences: true } : {}),
    })
    if (!sent && hold) this.heldModelLists.set(engine, preferences || this.heldModelLists.get(engine) === true)
    return sent
  }

  /** Model lists asked for while this chat had no socket (engine → preferences). */
  private heldModelLists = new Map<AgentEngine, boolean>()

  /** The user's main agent for new chats; the server stores it per token. */
  setDefaultEngine(engine: AgentEngine): void {
    this.send({ type: 'agent:set-default-engine', engine })
  }

  /** session:created reports the chat's engine. The chat's model went with
   *  session:create as a launch argument; a resume launches with the model the
   *  server keeps for the conversation. Nothing is re-applied here: a live
   *  `/model` after the start saved the pick as the CLI's default model.
   *  Only the user's own pick that found the chat restarting is applied now.
   *  When the server opened the chat on the other engine (the requested one is
   *  signed out), the pick belonged to the requested engine and is dropped. */
  private noteSessionEngine(engine: AgentEngine | undefined, model: string | undefined): void {
    // Modes belong to the engine that published them: another engine
    // publishes its own (or none).
    const requested = this.config.engine
    const sameEngine = !engine || !requested || engine === requested
    if (engine && engine !== this.engine) {
      this.claudePermissions = undefined
      this.codexCollaboration = undefined
      this.appliedPermissionChoice = undefined
    }
    if (engine) this.engine = engine
    const lists = [...this.heldModelLists]
    this.heldModelLists.clear()
    for (const [id, preferences] of lists) this.requestEngineModels(id, preferences)
    this.pendingModel = null
    const pick = this.unsentPick
    this.unsentPick = null
    if (!pick) return
    // A pick of the other engine continues the chat there; a pick of this
    // engine is sent only if the chat did not start on it already.
    const otherEngine = !!pick.picked && pick.picked !== this.getEngine()
    if (otherEngine || (sameEngine && model !== pick.model)) this.changeModel(pick.model, pick.picked, pick.shownTurn)
  }

  /** Resume a previous session by conversationId. */
  resume(conversationId: string): void {
    const basePrompt = ConnectionManager.getBasePrompt?.(this.config.cwd) ?? ''
    this.send({
      type: 'session:resume',
      ...(this.config.engine ? { engine: this.config.engine } : {}),
      ...(this.prepareHookSnapshot ? { codexHookProtocol: 1 as const, hookSyncFailed: this.hookSyncFailed } : {}),
      noSpawnOnNotFound: true,
      token: this.config.token,
      conversationId,
      cwd: this.config.cwd,
      cols: 120,
      rows: 40,
      protocolVersion: CLIENT_STREAM_PROTOCOL,
      history: { mode: 'paged' },
      ...(basePrompt ? { basePrompt } : {}),
      ...(ConnectionManager.hostDeclaration ? { host: ConnectionManager.hostDeclaration } : {}),
    })
  }

  /** Request raw JSONL file content from the server for download.
   *  Resolves with the file content or an error. */
  /** Point the mirror at this conversation's file. Cheap and idempotent — the
   *  conversation id can be learned more than once (resume, restart). */
  private ensureMirror(): void {
    const dir = process.env.KAMIN_CACHE_DIR
    // While held, the live session is NOT the stored conversation: mirroring it
    // under the stored id would corrupt that conversation's local copy.
    if (!dir || !this.conversationId || this.mirror || this.identityHold) return
    try {
      const root = path.join(dir, 'transcripts')
      fs.mkdirSync(root, { recursive: true })
      this.mirror = new TranscriptMirror(root, this.conversationId)
    } catch {
      this.mirror = null // no local copy this run; the session is unaffected
    }
  }

  /** What our local copy can prove it holds — the resume point handed to the
   *  server. `null` means "send me everything". */
  async getMirrorCursor(): Promise<{
    head: string
    pos: number
    lastPos?: number
    lastUuid?: string
  } | null> {
    this.ensureMirror()
    const cursor = await this.mirror?.readCursor()
    return cursor ?? null
  }

  /** The tail of the local copy, for painting the chat before the network
   *  answers at all. */
  async readMirrorTail(maxRecords: number): Promise<unknown[]> {
    this.ensureMirror()
    if (!(await this.mirror?.readCursor())) return []
    return (await this.mirror?.readTail(maxRecords)) ?? []
  }

  /** Serve the page of records just OLDER than `beforePos` (the webview's oldest
   *  held byte offset) so a windowed chat can grow upward on scroll. Delivered on
   *  a DEDICATED channel — the renderer prepends them as-is (they are already in
   *  file order and entirely older than the window), never re-sorting the store.
   *  The server owns byte positions; the disk mirror is a fallback while offline. */
  async loadOlderPage(beforePos: number, count: number): Promise<void> {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.sendRaw({
        type: 'jsonl:segment-request',
        ...(this.requestedSegment ?? { fromTs: '', toTs: '' }),
        beforePos,
        paged: true,
      })
      return
    }
    this.ensureMirror()
    // Offline, an empty page is not the start of the history: the mirror may
    // not hold that range, or cannot be read. Say so, and the chat asks again.
    let records: unknown[] = []
    try {
      records = (await this.mirror?.readRange(beforePos, count)) ?? []
    } catch (error) {
      console.warn(`[transcript-mirror] older page unreadable: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.window.webContents.send('jsonl:older-page', this.tabId, {
      beforePos,
      records,
      ...(records.length === 0 && beforePos > 0 ? { unavailable: true } : {}),
      ...(this.requestedSegment ?? {}),
    })
  }

  /** The FULL compact-segment index — every segment with visible-message counts,
   *  not just the ones in the renderer's resident window. Computed server-side
   *  from the authoritative transcript and pushed with replayComplete; this
   *  on-demand path just re-sends the cached copy (a webview reload re-requests
   *  it). Empty until the first replay-complete lands. */
  loadBoundaries(): void {
    const index = this.lastSegmentIndex ?? { boundaries: [], counts: [] }
    this.window.webContents.send('jsonl:boundaries-result', this.tabId, index)
  }

  /** The newest page of an archived compact segment, identified by its boundaries — the renderer
   *  replaces its window with it (the "view an old conversation" path). Served by
   *  the SERVER from the authoritative file (the local mirror is a bounded tail
   *  and may not hold an old range); the response arrives on `jsonl:segment-response`
   *  and is forwarded to the renderer. Empty fromTs = from the start; empty
   *  toTs = to the newest. */
  private requestedSegment: { fromTs: string; toTs: string } | null = null

  loadSegment(fromTs: string, toTs: string): void {
    this.requestedSegment = { fromTs, toTs }
    this.sendRaw({ type: 'jsonl:segment-request', fromTs, toTs, paged: true })
  }

  /** The subagent the Agents reader has open. A dormant chat has no socket when
   *  the reader opens; the selection is sent again once the session is up. */
  private selectedSubagent: string | null = null

  selectSubagent(agentId: string | null): void {
    this.selectedSubagent = agentId
    this.sendRaw({ type: 'jsonl:subagent-select', agentId })
  }

  requestJsonlDownload(agentId?: string): Promise<DownloadResult> {
    // The caller shows this result: a failed download is never a silent button.
    return this.download.request(agentId)
  }

  // ─── Private ────────────────────────────────────────────

  commandAction(action: 'list' | 'stop' | 'output' | 'clear', id = ''): void {
    if (action === 'list') {
      // `id === 'refresh'`: the view just mounted and needs the snapshot even
      // when nothing changed. Otherwise only changes are published.
      const sessionId = this.state.sessionId ?? ''
      this.commands.list(sessionId, id === 'refresh')
      if (this.commands.needsServerList(sessionId)) this.send({ type: 'commands:list' })
    } else if (action === 'clear') {
      this.commands.clear()
      this.commands.list(this.state.sessionId ?? '')
      this.send({ type: 'commands:clear' })
    } else if (!this.commands.localAction(action, id))
      this.send({
        type: action === 'stop' ? 'commands:stop' : 'commands:output',
        id,
      })
  }

  private deferredHistory: ServerMessage[] = []

  private dispatchMessage(msg: ServerMessage): void {
    if (this.disposed) return
    if (
      msg.type === 'session:submission' &&
      msg.localResponseKind === 'session-help' &&
      msg.state === 'read' &&
      !msg.localResponseTitle
    ) {
      const receipt = msg
      const engine = receipt.localResponseEngine ?? this.engine ?? LEGACY_ENGINE
      const info =
        ConnectionManager.engines.find((info) => info.id === engine) ??
        KNOWN_ENGINES.find((info) => info.id === engine) ??
        undescribedEngine(engine)
      void this.helpSnapshots
        .resolve(
          receipt,
          info,
          () =>
            ipcMain.invokeHandler('skills:list', { sender: this.window.webContents }, this.tabId) as Promise<
              Parameters<typeof import('../../../../webview/shared/session-commands').skillCommands>[0]
            >,
        )
        .then((card) => this.dispatchMessage({ ...receipt, ...card }))
      return
    }
    if (msg.type === 'session:handoff') {
      if (msg.sessionId === this.handoffWait?.sessionId) this.handoffWait?.finish(msg.transferable)
      return
    }
    if (msg.type === 'session:closed') {
      if (!msg.sessionId || msg.sessionId === this.handoffWait?.sessionId) this.handoffWait?.finish()
      return
    }
    if (msg.type === 'session:closing') return
    if (msg.type === 'session:submission') {
      // A live refusal keeps its draft here before anything else forgets it:
      // the view that sent it may no longer exist.
      if (msg.rejected && !msg.snapshot && !msg.actionRejected && msg.id)
        this.restores.note(
          msg.id,
          draftOf(msg.restore) ??
            draftOf(this.submissions.original(msg.id)) ?? {
              draft: { text: String(msg.text ?? ''), attachments: [] },
              unrestored: [],
            },
        )
      if (!msg.actionRejected) this.submissions.receive(msg)
      msg = { ...msg, retryable: false }
      if (msg.known)
        msg = {
          ...msg,
          known: [...new Set([...msg.known, ...this.submissions.tracked()])],
        }
    }
    if (msg.type === 'session:resume-not-found' || (msg.type === 'session:created' && msg.resumeNotFound)) {
      // Old servers ignored the opt-in and already spawned: end the temporary
      // CLI before exposing any authenticated state, output, or identity.
      if (msg.type === 'session:created') this.sendRaw({ type: 'session:end' })
      this.pendingNewConversation = false
      this.noteResumeNotFound()
      return
    }
    if (msg.type === 'session:output' && this.state.status !== 'authenticated') return
    if (this.identityHold && msg.type !== 'session:created' && msg.type !== 'session:error') return

    if (
      (msg.type === 'jsonl:entries' || msg.type === 'jsonl:status' || msg.type === 'jsonl:subagent-entries') &&
      msg.revision !== undefined
    ) {
      if (msg.sessionId !== this.state.sessionId || !Number.isSafeInteger(msg.revision) || msg.revision < 1) return
      const current = this.conversationIdentityRevision
      if (!current || current.sessionId !== msg.sessionId || msg.revision > current.revision) {
        this.deferredHistory.push(msg)
        if (this.deferredHistory.length > 256) this.deferredHistory.shift()
        return
      }
      if (msg.revision !== current.revision || msg.conversationId !== this.conversationId) return
    }

    if (msg.type === 'session:created' && this.configWait) {
      if (msg.cliPending && this.configWait.sock === this.ws) {
        this.configWait.held = true
        this.sendConfigReady()
      } else this.configWait = null
    }
    if (msg.type === 'session:created' || msg.type === 'session:started') this.sessionEndProtocol = msg.sessionEndProtocol === 1
    if (msg.type === 'session:created' || msg.type === 'session:restarted' || msg.type === 'session:started') {
      this.hibernating = false
      this.mcpTaskOwner = msg.mcpTaskOwner
    }
    if (msg.type === 'session:activity' && typeof (msg as any).hibernation === 'string') {
      this.hibernating = (msg as any).hibernation !== 'awake'
    }
    if (msg.type === 'commands:request') {
      this.send({
        type: 'commands:report',
        report: {
          calls: [...this.pendingMcpCalls]
            .filter(([, call]) => !call.taskOwner || call.taskOwner === this.mcpTaskOwner)
            .slice(0, 128)
            .map(([id, call]) => ({ id, output: call.output ?? '' })),
          shells: backgroundShellSnapshot(this.tabId, this.mcpTaskOwner),
        },
      })
      return
    }
    if (msg.type === 'commands:stop-shell') {
      if (msg.owner === this.mcpTaskOwner) void stopBackgroundShellForOwner(this.tabId, this.mcpTaskOwner, msg.id)
      return
    }
    if (msg.type === 'commands:snapshot') {
      if (msg.snapshot.sessionId === this.state.sessionId) this.commands.receive(msg.snapshot)
      return
    }
    if (msg.type === 'commands:output') {
      this.window.webContents.send(msg.type, this.tabId, {
        id: msg.id,
        output: msg.output,
      })
      return
    }
    if (msg.type === 'mcp:cancel') {
      if (msg.taskOwner === this.mcpTaskOwner && msg.taskOwner) this.executor?.cancel(msg.taskOwner, msg.requestId)
      cancelMcpCall(this.mcpCallCtx(), msg.requestId, msg.taskOwner)
      return
    }
    if (msg.type === 'mcp:call' || msg.type === 'mcp:task-status') {
      if (msg.executorId) {
        const sessionId = this.mcpSessionId
        const owner = this.mcpTaskOwner
        const socket = this.ws
        if (!sessionId) return
        const transport = {
          owner,
          sessionId,
          current: () =>
            this.ws === socket &&
            this.mcpSessionId === sessionId &&
            this.mcpTaskOwner === owner &&
            this.state.status === 'authenticated',
          send: (frame: ClientMessage) => this.send(frame),
          deliver: (outcome: Extract<ClientMessage, { type: 'mcp:response' | 'mcp:denied' }>) =>
            this.mcpResults.deliver(sessionId, outcome),
        }
        void (
          msg.type === 'mcp:task-status'
            ? this.taskExecutor.status(msg, transport)
            : this.taskExecutor.offer(msg, {
                ...transport,
                execute: (offer) => runMcpCall(this.mcpCallCtx(), offer),
              })
        ).catch((error) => {
          console.warn('[Bridge] Durable MCP offer/outcome will be retried', error)
          this.reportMcpDeliveryFailure()
        })
        return
      }
      for (const [id, expires] of this.recentMcpCalls) {
        if (Date.now() >= expires) this.recentMcpCalls.delete(id)
      }
      if (this.pendingMcpCalls.has(msg.requestId) || this.recentMcpCalls.has(msg.requestId)) return
      this.recentMcpCalls.set(msg.requestId, Date.now() + 120_000)
      if (this.recentMcpCalls.size > 4096) this.recentMcpCalls.delete(this.recentMcpCalls.keys().next().value!)
    }
    if (msg.type === 'mcp:receipt-ack') {
      if (msg.sessionId === this.mcpSessionId)
        void this.taskExecutor
          .release(msg, this.mcpTaskOwner)
          .catch((error) => console.warn('[Bridge] MCP receipt cleanup failed; announcement will retry', error))
      return
    }
    if (msg.type === 'mcp:result-ack') {
      if (msg.sessionId === this.mcpSessionId && this.pendingMcpCalls.has(msg.requestId)) {
        this.recentMcpCalls.set(msg.requestId, Date.now() + 120_000)
      }
      if (msg.executorId && msg.sessionId === this.mcpSessionId) {
        const socket = this.ws
        const owner = this.mcpTaskOwner
        // Keep retransmitting the outcome until its local acknowledgement is
        // durable too. Otherwise a failed write leaves an uncollectable result.
        void this.taskExecutor
          .acknowledge(msg, owner)
          .then((accepted) => {
            if (!accepted) return
            this.mcpResults.acknowledge(msg.sessionId, msg.requestId, msg.accepted)
            if (msg.accepted && msg.taskOwner === owner && this.ws === socket && this.mcpSessionId === msg.sessionId)
              this.send({
                type: 'mcp:receipt',
                sessionId: msg.sessionId,
                requestId: msg.requestId,
                taskOwner: msg.taskOwner!,
                executorId: msg.executorId!,
                state: 'acknowledged',
              })
          })
          .catch((error) => console.warn('[Bridge] MCP receipt acknowledgement will be retried', error))
      } else this.mcpResults.acknowledge(msg.sessionId, msg.requestId, msg.accepted)
      return
    }
    handleServerMessage(msg, {
      window: this.window,
      tabId: this.tabId,
      batcher: this.batcher,
      markConsoleFrame: (total) =>
        typeof total === 'number' && Number.isSafeInteger(total) && total >= 0 ? this.drawnRelay.sent(total) : undefined,
      setState: (s) => this.setState(s),
      terminateSessionWithError: (error, awaitClosed) => this.terminateSessionWithError(error, awaitClosed),
      holdRefusal: (error) => {
        this.heldRefusal = error
      },
      rejectConfiguration: (error) => {
        this.clearEstablishTimer()
        // Refused because this machine's own snapshot upload failed (the
        // server was restarting, the network dropped): a transient cause on
        // our side, not the user's configuration. Reconnecting uploads the
        // snapshot again and starts with the result, as Retry does, so a
        // sleeping chat does not stay on "Sending" until someone clicks it.
        if (this.hookSyncFailed) {
          this.scheduleReconnect()
          return
        }
        this.cancelReconnect()
        this.setState({
          ...this.state,
          status: 'error',
          error,
          nextRetryAt: undefined,
          retryAttempt: undefined,
        })
      },
      setLastModel: (m) => {
        this.lastModel = m
      },
      setSettingsDir: (d) => {
        this.settingsDir = d
      },
      setConversationId: (id, revision, sessionId) => {
        if (revision !== undefined) {
          if (!sessionId || sessionId !== this.state.sessionId || !Number.isSafeInteger(revision) || revision < 1)
            return false
          const current = this.conversationIdentityRevision
          if (current && current.sessionId === sessionId && revision < current.revision) return false
          if (current && current.sessionId === sessionId && revision === current.revision && id !== this.conversationId)
            return false
          if (!this.adoptConversationId(id)) return false
          this.conversationIdentityRevision = { sessionId, revision }
          this.send({
            type: 'session:conversation-id-ack',
            sessionId,
            conversationId: id,
            revision,
          })
          return true
        }
        return this.adoptConversationId(id)
      },
      scheduleReconnect: () => this.scheduleReconnect(),
      resetReconnectAttempt: () => {
        this.armStabilityReset()
      },
      noteSessionCreated: () => {
        this.noteSessionCreated()
      },
      noteSessionExit: () => {
        this.noteSessionExit()
      },
      noteIdentityConfirmed: () => {
        this.noteIdentityConfirmed()
      },
      clearJsonlCache: () => {
        this.cachedJsonlEntries = []
        this.cachedSubagentEntries.clear()
        this.cachedJsonlStatus = null
        this.cachedStreamingEntry = null
      },
      noteTranscriptFingerprint: (head) => {
        // Records only start being mirrored once we know WHICH file they belong
        // to — a copy with no identity could never be proven a prefix later, so
        // writing it would be wasted disk.
        this.mirrorHead = head
        this.ensureMirror()
        // The history that streamed BEFORE this point (a resumed session's whole
        // transcript) was never mirrored — the append path was gated on this very
        // head. Write it down now, in file order, so the windowed store can
        // scroll it back after eviction instead of losing it. Idempotent on a
        // lived-from-start session: its first replay-complete has an empty cache,
        // so this no-ops and live appends build the mirror as before.
        if (this.cachedJsonlEntries.length > 0) {
          void this.mirror?.rewriteInOrder(
            this.cachedJsonlEntries as {
              _pos?: number
              _posEnd?: number
              uuid?: string
            }[],
            head,
          )
        }
      },
      resetTranscriptMirror: () => {
        this.mirrorHead = null
        void this.mirror?.reset()
      },
      resolveDownload: (frame) => this.download.response(frame),
      beginDownload: (frame) => this.download.begin(frame),
      appendDownloadChunk: (frame) => this.download.chunk(frame),
      endDownload: (frame) => this.download.end(frame),
      pushJsonlCache: (entries, replay) => {
        // Only records the cache does not hold; costs the batch, not the cache.
        this.jsonlKeys.appendNew(this.cachedJsonlEntries, entries)
        // Persist as they arrive. Never a bulk dump: an append-only mirror can
        // be resumed after a crash, and writing the whole transcript at once is
        // exactly the stall this is meant to remove.
        //
        // ТОЛЬКО живой хвост: реплейные батчи (replay:true) приходят вне
        // файла-порядка (tail-preview и emitRangeFromEnd шлют ХВОСТ первым) —
        // append по ним прыгал курсором на конец файла, и всё, что реплей не
        // успел дослать до следующего рестарта PTY, навсегда отсекалось
        // фильтром «_pos >= cursor» (прод: «моё сообщение не отрисовалось»,
        // дыра строк 7092-7116). Историю зеркалу отдаёт rewriteInOrder на
        // replayComplete — целиком и в порядке файла.
        if (!replay && this.mirrorHead)
          void this.mirror?.append(entries as { _pos?: number; uuid?: string }[], this.mirrorHead)
      },
      getCachedJsonl: () => this.cachedJsonlEntries,
      setCachedStreamingEntry: (e) => {
        this.cachedStreamingEntry = e
      },
      getCachedStreamingEntry: () => this.cachedStreamingEntry,
      appendCachedStreamingDelta: (delta) => {
        appendStreamingText(this.cachedStreamingEntry, delta)
      },
      pushSubagentCache: (key, agentName, agentId, entries) => {
        this.cachedSubagentEntries.push(key, agentName, agentId, entries)
      },
      setCachedJsonlStatus: (s) => {
        this.cachedJsonlStatus = s
      },
      isRendererMuted: () => this.rendererMuted,
      setSegmentIndex: (index) => {
        this.lastSegmentIndex = index
      },
      isIntentionallyDisconnected: () => this.intentionalDisconnect,
      notifyAuthenticated: () => {
        // A selection made while create/resume was in flight must precede any
        // queued input on the newly authenticated session.
        const activeSessionId = this.getSessionId()
        if (activeSessionId) this.sendRaw({ type: 'session:workspace-permission', sessionId: activeSessionId, mode: this.permissionMode })
        if (this.permissionChoice) ConnectionManager.onWorkspacePermission?.(this.tabId, this.permissionMode)
        this.applyPermissionChoice()
        const sessionId = this.state.sessionId
        const sameSession = sessionId !== undefined && sessionId === this.authenticatedSessionId
        // Only the session that asked a question can take its answer: a new
        // one (a replaced server, an ended session) withdraws the old cards.
        // A reattach keeps them; the server offers its open ones again.
        if (!sameSession) for (const requestId of [...this.pendingElicitations]) this.settleHeldElicitation(requestId)
        this.submissions.reattached(sameSession, (text, id, original) => this.submitText(text, id, original))
        this.authenticatedSessionId = sessionId
        this.submissions.resume((text, id, original) => this.submitText(text, id, original))
        if (this.selectedSubagent) this.sendRaw({ type: 'jsonl:subagent-select', agentId: this.selectedSubagent })
        this.flushOutbox()
        ConnectionManager.onAuthenticated?.(this)
      },
      noteUsage: (usage) => {
        this.lastUsage = usage
      },
      notifyElicitationRequest: (p) => {
        this.pendingElicitations.add(p.requestId)
        ConnectionManager.onElicitationRequest?.(this.tabId, p)
      },
      settleElicitation: (requestId) => this.settleHeldElicitation(requestId),
      notifySessionTitle: (t) => ConnectionManager.onSessionTitle?.(this.tabId, t),
      notifyConversationId: (id) => ConnectionManager.onConversationId?.(this.tabId, id),
      noteClaudePermissions: (value, id) => {
        // Only an engine with session permission modes has them (an engine
        // with collaboration modes reports those through noteCollaboration).
        if (id === undefined || (id === this.getSessionId() && this.engineModes() === 'session')) {
          const previousMode = this.claudePermissions?.selected
          const target = this.targetNativeMode()
          // A refused change is kept, not forgotten: its reason stays visible
          // and it is sent again at the next idle point or reason-free report.
          if (value?.reason && target && value.selected !== target) {
            this.permissionRetryReason = value.reason
            this.appliedPermissionChoice = undefined
          } else if (!target || value?.selected === target) this.permissionRetryReason = undefined
          this.claudePermissions = value && !value.reason && this.permissionRetryReason ? { ...value, reason: this.permissionRetryReason } : value
          const info = ConnectionManager.engines.find((info) => info.id === this.getEngine())
          // A gateway enforces its native mode through Bridge, so Plan entered
          // in its Console is the Bridge policy too, and leaving it returns.
          // Other engines enforce their own Plan; effectivePermission shows it.
          if (info?.workspacePermissionsFollowMode && value?.selected === 'plan' && previousMode !== 'plan') this.enterPlanMode()
          else if (previousMode === 'plan' && value?.selected && value.selected !== 'plan') this.finishPlanMode(true)
          else if (info?.workspacePermissionsFollowMode && this.permissionChoice?.origin !== 'manual' && !this.permissionChoice?.beforePlan
            && value?.selected && value.selected !== 'plan' && previousMode !== value.selected) {
            // Without a manual choice a gateway follows its Console. Its native
            // 'default' delegates to Bridge: that is the default policy, not 'ask'.
            const followed = value.selected === 'default' ? DEFAULT_WORKSPACE_PERMISSION : workspaceMode(value.selected)
            // The engine half names the Console mode only when it maps back to it
            // ('auto' does not), so a later apply never overrides the Console.
            if (followed && this.permissionChoice) this.permissionChoice = { ...this.permissionChoice, workspace: followed,
              engine: nativePermission(followed, true) === value.selected ? followed : undefined }
            if (followed && (this.permissionChoice || !this.restoredWorkspacePermission)) this.setPermissionMode(followed)
          }
          if (!value) this.appliedPermissionChoice = undefined
          this.settlePendingWorkspace()
          if (!value?.reason) this.applyPermissionChoice()
        }
      },
      noteCollaboration: (value, id) => {
        if (!id || id === this.getSessionId()) {
          const previous = this.codexCollaboration?.selected
          this.codexCollaboration = value
          // A chat now on an engine without session modes has nothing to wait for.
          this.settlePendingWorkspace()
          if (value?.selected === 'plan' && previous !== 'plan') this.enterPlanMode()
          else if (previous === 'plan' && value?.selected === 'default') this.finishPlanMode(true)
        }
      },
      noteEngines: (engines) => {
        if (engines.length) ConnectionManager.engines = engines
      },
      settleDeletion: (id, ok, error) => {
        const settle = this.pendingDeletions.get(id)
        this.pendingDeletions.delete(id)
        settle?.(
          ok
            ? { ok }
            : {
                ok,
                error: error ?? 'The server could not delete this conversation.',
              },
        )
      },
      noteSessionEngine: (engine, model) => this.noteSessionEngine(engine, model),
      settleEngineSwitch: (ok) => this.settleEngineSwitch(ok),
      notifyAgentPreferences: (engine) => ConnectionManager.onAgentPreferences?.(this.tabId, engine),
      notifySessionInfo: (effort, model) => {
        // Снимок для claude-bridge.getSessionInfo (тест-команды).
        if (effort) this.lastEffort = effort
        if (model) this.lastModel = model
        ConnectionManager.onSessionInfo?.(this.tabId, effort, model)
      },
      notifyTreeUpdate: (tree) => {
        if (ConnectionManager.enrichTree) ConnectionManager.enrichTree(tree)
        ConnectionManager.lastTree = tree
        this.window.webContents.send('tree-update', tree)
      },
      trackActivityForIdle: (rawTitle, isWorking, hookDriven) =>
        this.idleTracker.track(rawTitle, isWorking, hookDriven),
      noteReplayCompleteForIdle: () => this.idleTracker.noteReplayComplete(),
      notifyActivity: (working, hookDriven) => ConnectionManager.onActivity?.(this.tabId, working, hookDriven),
      handleMcpCall: (m) => {
        if (m.toolName !== 'ListWorkspaceSkills') {
          void runMcpCall(this.mcpCallCtx(), m)
          return
        }
        const config = this.config
        const conversation = this.conversationId
        // Freshness is best effort: a failed publication lists the current snapshot.
        void refreshComponents(config.serverUrl, config.token, config.cwd)
          .catch((error) => console.warn(`[sync] Component publication failed before listing skills: ${String(error)}`))
          .then(() => {
            if (this.disposed || this.config !== config || this.conversationId !== conversation)
              throw new Error('Conversation changed while publishing components')
            return runMcpCall(this.mcpCallCtx(), m)
          })
          .catch((error) => this.denyMcp(m.requestId, String(error)))
      },
      handleHookExecute: (m) => {
        void runHookExecute(this.mcpCallCtx(), m)
      },
    })
    if (msg.type === 'session:conversation-id') {
      const deferred = this.deferredHistory
      this.deferredHistory = []
      for (const frame of deferred) this.dispatchMessage(frame)
    }
  }

  /** Build the McpCallCtx bag once — wraps the bits of class state the
   *  pipeline helpers need to peek at. */
  private mcpCallCtx(): McpCallCtx {
    return {
      workingDirectory: () => tabWorkingDirectory(this.config.cwd),
      commandOwner: () => this.mcpTaskOwner,
      window: this.window,
      tabId: this.tabId,
      send: (m) => this.send(m),
      reportDeliveryFailure: () => this.reportMcpDeliveryFailure(),
      deliverResult: (outcome) => this.queueMcpResult(outcome),
      registerCancellation: (owner, id, cancel) => this.taskExecutor.attachCancellation(owner, id, cancel),
      pendingMcpCalls: this.pendingMcpCalls,
      pendingPermissions: this.pendingPermissions,
      permissionMode: () => this.permissionMode,
      permissionManager: this.permissionManager,
      denyMcp: (id, reason) => this.denyMcp(id, reason),
    }
  }

  /** Send a message to the server via WebSocket. Only sends if the
   *  connection is open. */
  private send(msg: ClientMessage): void {
    this.trySend(msg)
  }

  /** Whether a message (other than a resume) would reach the server now. */
  private canSend(): boolean {
    return !this.identityHold && this.ws?.readyState === WebSocket.OPEN
  }

  /** Whether the message was handed to an open socket of this session. */
  private trySend(msg: ClientMessage): boolean {
    if (this.identityHold && msg.type !== 'session:resume') return false
    if (this.ws?.readyState !== WebSocket.OPEN) return false
    try {
      this.ws.send(JSON.stringify(msg))
      return true
    } catch {
      return false
    }
  }

  private pendingDeletions = new Map<string, (result: DeletionResult) => void>()

  /** Deletes a conversation's server data and waits for the server's outcome
   *  (session:delete-result). A server without the reply, or none at all
   *  within the limit, is reported as unknown, never as success. */
  deleteConversationData(conversationId: string, timeoutMs = DELETION_TIMEOUT_MS): Promise<DeletionResult> {
    if (this.ws?.readyState !== WebSocket.OPEN || this.state.status !== 'authenticated')
      return Promise.resolve({
        ok: false,
        error: 'Bridge is not connected; the conversation was not deleted.',
      })
    this.pendingDeletions.get(conversationId)?.({
      ok: false,
      error: 'A newer deletion of this conversation replaced this one.',
    })
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (this.pendingDeletions.get(conversationId) !== finish) return
        this.pendingDeletions.delete(conversationId)
        resolve({
          ok: false,
          error: 'The server did not confirm the deletion; check the conversation and try again.',
        })
      }, timeoutMs)
      const finish = (result: DeletionResult) => {
        clearTimeout(timer)
        resolve(result)
      }
      this.pendingDeletions.set(conversationId, finish)
      this.sendRaw({ type: 'session:delete-data', conversationId })
    })
  }

  /** Send a raw JSON message (for server commands like session:delete-data) */
  sendRaw(msg: Record<string, unknown>): void {
    if (this.identityHold && !['session:create', 'session:resume', 'session:end'].includes(String(msg.type))) return
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg))
    }
  }

  /** Update internal state and notify renderer via IPC. */
  private setState(state: ExtendedConnectionState): void {
    if (this.identityHold && state.status !== 'authenticated') state = { ...state, resumeNotFound: true }
    const refusal = stickyRefusal(this.state.refusal, state, this.intentionalDisconnect)
    if (refusal !== state.refusal) state = { ...state, refusal }
    if (state.inputBytes === undefined && this.state.inputBytes !== undefined) state = { ...state, inputBytes: this.state.inputBytes }
    this.state = state
    this.stateRevision++
    // Session confirmed — the establish watchdog did its job; disarm + reset.
    if (state.status === 'authenticated') {
      this.clearEstablishTimer()
      this.establishFailures = 0
      if (state.sessionId) {
        if (this.mcpSessionId && this.mcpSessionId !== state.sessionId) {
          for (const [id, call] of this.pendingMcpCalls) {
            if (!call.taskOwner || call.taskOwner !== this.mcpTaskOwner) {
              this.abandonMcpCall(id)
            }
          }
          this.recentMcpCalls.clear()
        }
        this.mcpSessionId = state.sessionId
        this.mcpResults.attach(state.sessionId, this.mcpTaskOwner)
        this.announceExecutor()
      }
    } else {
      this.mcpResults.detach()
      this.commands.reset()
      // Both an explicit disconnect and transport loss cancel unanswered asks.
      // Reattach may deliver the denial, but cannot reopen the old approval.
      for (const resolve of this.pendingPermissions.values()) resolve('disconnected')
    }
    const rendererState = this.getState()
    this.window.webContents.send('connection-state-changed', this.tabId, rendererState)
    ConnectionManager.onStatus?.(this.tabId, rendererState.status)
  }

  /** One frame of the session socket. Any message the server sent counts as
   *  proof of life (a busy stream must not look dead between pings); a frame
   *  that cannot be read does not. A lost event leaves this chat on a state
   *  the server already left: it is reported without its content and the
   *  socket is closed, so the reattach restores the session from the server. */
  private receiveFrame(raw: { toString(): string }): void {
    const outcome = readFrame(raw, (msg) => this.dispatchMessage(msg))
    if (outcome.kind !== 'malformed') this.lastHeartbeatAt = Date.now()
    if (outcome.kind === 'ok') return
    const lost = describeLostFrame(outcome)
    const resync = this.lostFrames.shouldResync(Date.now())
    console.error(`[Bridge] tab ${this.tabId}: lost ${lost}${resync ? '; reattaching to restore the session' : ''}`)
    if (!resync || this.ws?.readyState !== WebSocket.OPEN) return
    const what = outcome.kind === 'failed' ? outcome.type : 'unreadable frame'
    this.ws.close(1011, `Lost server event: ${what}`.slice(0, 120))
  }

  /** `session:error` is a fatal lifecycle/protocol failure. Close our socket as
   * a safeguard even when connected to an older server that only sent the
   * frame but forgot to close; the normal close path schedules reattach. */
  private terminateSessionWithError(error: string, awaitClosed = false): void {
    this.setState({ ...this.state, status: 'error', error })
    // The server stops the CLI after this error and still relays its SessionEnd
    // here; it ends with session:closed. Only a server that announced the
    // protocol promises that message; any other keeps the immediate close.
    if (awaitClosed && this.sessionEndProtocol && this.ws?.readyState === WebSocket.OPEN) {
      const ctx = this.mcpCallCtx()
      waitForSessionClosed(this.ws, (msg, send) => runHookExecute({ ...ctx, send }, msg), () => {},
        () => this.scheduleReconnect())
      this.ws = null
      return
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      this.ws.close(1011, 'Session error')
      return
    }
    this.scheduleReconnect()
  }

  /** The socket closed without this side asking. A chat taken by another
   *  window is not reconnected by itself: the reconnect would take the session
   *  back, the other window would do the same, and the two would evict each
   *  other without end. It waits for the user's Retry, as any held refusal. */
  private closedByPeer(code: number, reason: string): void {
    if (code === SESSION_TAKEN_CLOSE_CODE) this.heldRefusal = SESSION_TAKEN_NOTICE
    this.setState({
      status: 'disconnected',
      error: reason ? `Connection closed: ${code} ${reason}` : undefined,
      closeCode: code,
    })
    this.scheduleReconnect()
  }

  /** Schedule reconnect with exponential backoff. 1s, 2s, 4s, 8s, 16s, 30s. */
  private scheduleReconnect(): void {
    if (this.intentionalDisconnect) return
    if (this.reconnectTimer) return
    if (this.heldRefusal !== null) {
      this.setState({ status: 'error', error: this.heldRefusal })
      return
    }
    if (this.resumeParked) {
      // INC-2026-0070: repeated fast exits of the resumed CLI. Re-resuming would
      // loop; a fresh session would silently rebind the tab. Wait for the user.
      this.setState({
        status: 'error',
        resumeNotFound: this.identityHold !== null,
        error: 'Resume keeps failing — choose Retry or Start new conversation',
      })
      return
    }

    const delay = Math.min(RECONNECT_BASE_MS * Math.pow(RECONNECT_MULTIPLIER, this.reconnectAttempt), RECONNECT_MAX_MS)
    this.reconnectAttempt++

    this.setState({
      status: 'connecting',
      error: `Reconnecting... (attempt ${this.reconnectAttempt}, ${Math.round(delay / 1000)}s)`,
      // The UI counts down to this instead of reprinting the delay: the text
      // above is already stale by the time anyone reads it, so a long backoff
      // was indistinguishable from a stalled one.
      nextRetryAt: Date.now() + delay,
      retryAttempt: this.reconnectAttempt,
    })

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null
      if (!this.intentionalDisconnect && this.config.token) {
        this.connect()
      }
    }, delay)
  }

  private cancelReconnect(): void {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
  }
}
