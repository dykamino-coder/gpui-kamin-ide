// What the lifecycle journal may hold. Every event, field and word is listed
// here: the types refuse another one where it is written, and lifecycleRecord
// checks the values again at run time, so no arbitrary text reaches the file.
import { createHash, createHmac, randomBytes } from 'node:crypto'
import os from 'node:os'
import { CONTINUATION_FALLBACKS } from '../conversation/continuation'

const secret = randomBytes(32)

const EVENTS = [
  'server_start',
  'server_shutdown',
  'db_requests_dedupe',
  'session_create',
  'session_detach',
  'session_reattach',
  'session_destroy',
  'session_finalize',
  'pty_exit',
  'resume_reuse',
  'resume_wait',
  // INC-2026-0070: what the client asked for and which identity it received.
  'session_request',
  // How a request ended when it did not start or reuse a session (or did).
  'session_request_end',
  'conversation_id',
  // INC-2026-0072: a session read another conversation of its project.
  'project_session_access',
  // Idle hibernation: the CLI process stops, the chat stays; a message wakes it.
  'session_hibernate',
  'session_wake',
  // An engine switch: how the joining engine got the conversation; and the
  // background sync of the conversation's other engines (continuation.ts).
  'engine_continue',
  'native_sync',
  // A CLI slash command Bridge typed on its own, with its cause (no argument).
  'bridge_command',
  // The ChatGPT app-server stopped and the thread was resumed on a new one.
  'codex_recover_start',
  'codex_recover_done',
  'codex_recover_failed',
  // The app-server was replaced and the thread moved; deferred = it stayed.
  'codex_move_start',
  'codex_move_done',
  'codex_move_deferred',
  'codex_move_failed',
  // /clear or /resume: the chat continues on another thread.
  'codex_thread_replaced',
  'codex_turn_stalled',
] as const
export type LifecycleEvent = (typeof EVENTS)[number]

const DESTROY_REASONS = [
  'unspecified',
  'explicit_end',
  'dashboard_kill',
  'replace_start',
  'replace_resume',
  'effort_restart',
  'model_restart',
  'engine_switch',
  'startup_failed',
  'startup_unclaimed',
  'unattached_reclaim',
  'detach_not_running',
  'detach_grace',
  'startup_timeout',
  'idle_timeout',
  'max_lifetime',
  'hibernate',
] as const
export type DestroyReason = (typeof DESTROY_REASONS)[number]

/** How a session:resume request ended: a session started or reused, or why
 *  it ended without one. superseded = a newer start of this socket took over. */
const RESUME_ENDS = [
  'started',
  'reused',
  'superseded',
  'invalid_token',
  'attach_refused',
  'reattach_failed',
  'configuration_error',
  'not_running',
  'asleep',
  'not_found',
  'engine_disabled',
  'failed',
  'auth_failed',
] as const
export type ResumeEnd = (typeof RESUME_ENDS)[number]

/** Fields that hold one of a few fixed words. */
const WORDS = {
  reason: [
    ...DESTROY_REASONS,
    'session-end',
    'pty-exit',
    'timeout',
    'shutdown',
    // Why an app-server was replaced (codex-host.ts RetireReason).
    'account-changed',
    'signed-out',
    'buffer-overflow',
  ],
  requestKind: ['create', 'resume'],
  requestEnd: RESUME_ENDS,
  // How createSession chose the settings directory: `found` = lookup located the
  // requested transcript, `fresh` = no resume requested, `fresh_not_found` =
  // resume requested but the transcript exists nowhere, `reuse` = restart.
  settingsDirSource: ['found', 'fresh', 'fresh_not_found', 'reuse'],
  // Why a session:conversation-id was published: first discovery on the session,
  // a changed id on a running session (compact chain / newer file), another
  // conversation resumed in the running CLI, or the re-send of a live reattach.
  idSource: ['discovered', 'changed', 'resumed', 'reattach'],
  tool: [
    'project_sessions_list',
    'project_session_read',
    'project_session_raw',
    'project_session_search',
    'project_session_outline',
    'project_session_subagents',
    'project_session_brief',
  ],
  outcome: ['ok', 'not_found', 'invalid', 'error', 'cancelled'],
  status: [
    'backup-started',
    'delete-started',
    'done',
    'already-done',
    'skipped-no-space',
    'blocked-backup',
    'attempt-limit',
    'failed',
  ],
  continuation: ['resume', 'fresh'],
  delivery: ['native', 'block', 'none'],
  command: ['model', 'effort', 'mcp', 'other'],
  cause: ['session:change-model', 'session:change-effort', 'agent-switch-model', 'pending-effort', 'mcp-check'],
} as const
const NUMBERS = [
  'ageMs',
  'idleMs',
  'graceMs',
  'waitedMs',
  'slotMs',
  'startMs',
  'bootMs',
  'stallMs',
  'exitCode',
  'bytes',
  'entries',
] as const
const FLAGS = [
  'isSubAgent',
  'suppressed',
  'resumeRequested',
  'resumeNotFound',
  'settingsDirFound',
  'self',
  'urgent',
  'written',
] as const
/** Raw conversation ids never enter the file — only their stable refs. */
const CONVERSATIONS = {
  resumeConversationId: 'resumeRef',
  resolvedConversationId: 'resolvedRef',
  conversationId: 'conversationRef',
  previousConversationId: 'previousRef',
} as const

export type LifecycleFields = {
  [K in keyof typeof WORDS]?: (typeof WORDS)[K][number] | undefined
} & { [K in (typeof NUMBERS)[number]]?: number | null | undefined } & {
  [K in (typeof FLAGS)[number]]?: boolean | undefined
} & { [K in keyof typeof CONVERSATIONS | 'sessionId' | 'tokenId' | 'engine' | 'fallback']?: string | undefined } & {
  /** What failed. Only its class is written, never its text. */
  error?: unknown
}

/** An engine registry id (engine/engines.ts): a short lowercase name. */
const ENGINE_ID = /^[a-z][a-z0-9-]{0,31}$/
const FAILURES = new Set([
  'JsonRpcError',
  'JsonRpcClosedError',
  'JsonRpcTimeoutError',
  'CodexThreadBusyError',
  'CodexRestartPausedError',
  'CodexHomeBusyError',
])

/** The class of an error or of its cause: a Bridge error's name or a system
 *  error's code. Its message can hold a path or an answer of the provider. */
function failureOf(error: unknown): string {
  for (let at = error, depth = 0; at instanceof Error && depth < 5; at = at.cause, depth++) {
    if (FAILURES.has(at.name)) return at.name
    const { code } = at as NodeJS.ErrnoException
    if (typeof code === 'string' && Object.hasOwn(os.constants.errno, code)) return code
  }
  return 'other'
}

/** Stable pseudonym of a CLI conversation id (INC-2026-0070). Unkeyed on
 *  purpose: the same id must map to the same ref across container recreations
 *  (the per-boot HMAC above cannot) and in the KaminIDE client's incident log,
 *  which computes the identical value. 48 bits of a domain-separated digest do
 *  not reveal a random UUID; only a holder of the raw id can confirm a match.
 *  Keep the domain string in sync with the client's copy. */
export function conversationRef(id: string): string {
  return createHash('sha256').update(`kamin-conversation-ref-v1:${id}`).digest('hex').slice(0, 12)
}

/** The part of a journal line these fields may contribute, or undefined for an unlisted event. */
export function lifecycleRecord(event: LifecycleEvent, fields: LifecycleFields): Record<string, unknown> | undefined {
  if (!EVENTS.includes(event)) return undefined
  const record: Record<string, unknown> = {}
  if (typeof fields.sessionId === 'string') {
    record.session = createHmac('sha256', secret).update(fields.sessionId).digest('hex').slice(0, 24)
  }
  if (typeof fields.tokenId === 'string' && fields.tokenId.length > 0) {
    // Stable across boots so access by one token can be correlated; not reversible.
    record.tokenRef = createHash('sha256').update(`kamin-token-ref-v1:${fields.tokenId}`).digest('hex').slice(0, 12)
  }
  for (const [name, words] of Object.entries(WORDS)) {
    const value = fields[name as keyof typeof WORDS]
    if (value !== undefined && (words as readonly string[]).includes(value)) record[name] = value
  }
  for (const name of NUMBERS) if (Number.isSafeInteger(fields[name])) record[name] = fields[name]
  for (const name of FLAGS) if (typeof fields[name] === 'boolean') record[name] = fields[name]
  for (const [name, ref] of Object.entries(CONVERSATIONS)) {
    const value = fields[name as keyof typeof CONVERSATIONS]
    if (typeof value === 'string' && value.length > 0) record[ref] = conversationRef(value)
  }
  if (typeof fields.engine === 'string' && ENGINE_ID.test(fields.engine)) record.engine = fields.engine
  if (typeof fields.fallback === 'string' && CONTINUATION_FALLBACKS.has(fields.fallback))
    record.fallback = fields.fallback
  if (fields.error !== undefined) record.failure = failureOf(fields.error)
  return record
}
