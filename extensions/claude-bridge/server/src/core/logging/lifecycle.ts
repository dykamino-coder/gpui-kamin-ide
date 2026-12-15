// Persistent metadata only. Legacy logging accepts arbitrary payloads and must
// never share this volume. One server process owns the fixed rotation files.
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { CONTINUATION_FALLBACKS } from '../conversation/continuation'

export const LIFECYCLE_FILE_BYTES = 1024 * 1024
export const LIFECYCLE_BACKUPS = 4
const boot = randomUUID()
const secret = randomBytes(32)
let sequence = 0
let lastWarning = -Infinity

const EVENTS = new Set([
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
])
const BRIDGE_COMMANDS = new Set(['model', 'effort', 'mcp', 'other'])
const BRIDGE_CAUSES = new Set([
  'session:change-model',
  'session:change-effort',
  'agent-switch-model',
  'pending-effort',
  'mcp-check',
])
const CONTINUATIONS = new Set(['resume', 'fresh'])
const DELIVERIES = new Set(['native', 'block', 'none'])
const FALLBACKS = CONTINUATION_FALLBACKS
/** An engine registry id (engine/engines.ts): a short lowercase name. */
const ENGINE_ID = /^[a-z][a-z0-9-]{0,31}$/
const REQUEST_KINDS = new Set(['create', 'resume'])
/** How a session:resume request ended: a session started or
eused, or why
 *  it ended without one. superseded = a newer start of this socket took over. */
export type ResumeEnd =
  | 'started'
  | 'reused'
  | 'superseded'
  | 'invalid_token'
  | 'attach_refused'
  | 'reattach_failed'
  | 'configuration_error'
  | 'not_found'
  | 'engine_disabled'
  | 'failed'
  | 'auth_failed'
const REQUEST_ENDS = new Set<string>([
  'started',
  'reused',
  'superseded',
  'invalid_token',
  'attach_refused',
  'reattach_failed',
  'configuration_error',
  'not_found',
  'engine_disabled',
  'failed',
  'auth_failed',
] satisfies ResumeEnd[])
// How createSession chose the settings directory: `found` = lookup located the
// requested transcript, `fresh` = no resume requested, `fresh_not_found` =
// resume requested but the transcript exists nowhere, `reuse` = restart.
const SETTINGS_DIR_SOURCES = new Set(['found', 'fresh', 'fresh_not_found', 'reuse'])
// Why a session:conversation-id was published: first discovery on the session,
// a changed id on a running session (compact chain / newer file) or the
// re-send that accompanies a live reattach.
const ID_SOURCES = new Set(['discovered', 'changed', 'reattach'])
const ACCESS_TOOLS = new Set([
  'project_sessions_list',
  'project_session_read',
  'project_session_raw',
  'project_session_search',
  'project_session_outline',
  'project_session_subagents',
  'project_session_brief',
])
const ACCESS_OUTCOMES = new Set(['ok', 'not_found', 'invalid', 'error', 'cancelled'])
const DEDUPE_STATUSES = new Set([
  'backup-started',
  'delete-started',
  'done',
  'already-done',
  'skipped-no-space',
  'blocked-backup',
  'attempt-limit',
  'failed',
])
const REASONS = new Set([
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
  'session-end',
  'pty-exit',
  'timeout',
  'shutdown',
])
export type DestroyReason =
  | 'unspecified'
  | 'explicit_end'
  | 'dashboard_kill'
  | 'replace_start'
  | 'replace_resume'
  | 'effort_restart'
  | 'model_restart'
  | 'engine_switch'
  | 'startup_failed'
  | 'startup_unclaimed'
  | 'unattached_reclaim'
  | 'detach_not_running'
  | 'detach_grace'
  | 'startup_timeout'
  | 'idle_timeout'
  | 'max_lifetime'
  | 'hibernate'

/** Stable pseudonym of a CLI conversation id (INC-2026-0070). Unkeyed on
 *  purpose: the same id must map to the same ref across container recreations
 *  (the per-boot HMAC above cannot) and in the KaminIDE client's incident log,
 *  which computes the identical value. 48 bits of a domain-separated digest do
 *  not reveal a random UUID; only a holder of the raw id can confirm a match.
 *  Keep the domain string in sync with the client's copy. */
export function conversationRef(id: string): string {
  return createHash('sha256').update(`kamin-conversation-ref-v1:${id}`).digest('hex').slice(0, 12)
}

/** Values are checked again at runtime; no arbitrary strings enter the file. */
export function lifecycleLog(event: string, fields: Record<string, unknown> = {}): void {
  if (!EVENTS.has(event)) return
  const record: Record<string, unknown> = {
    v: 1,
    timestamp: new Date().toISOString(),
    boot,
    sequence: ++sequence,
    event,
  }
  if (typeof fields.sessionId === 'string') {
    record.session = createHmac('sha256', secret).update(fields.sessionId).digest('hex').slice(0, 24)
  }
  if (typeof fields.reason === 'string' && REASONS.has(fields.reason)) record.reason = fields.reason
  if (typeof fields.tokenId === 'string' && fields.tokenId.length > 0) {
    // Stable across boots so access by one token can be correlated; not reversible.
    record.tokenRef = createHash('sha256').update(`kamin-token-ref-v1:${fields.tokenId}`).digest('hex').slice(0, 12)
  }
  for (const name of [
    'ageMs',
    'idleMs',
    'graceMs',
    'waitedMs',
    'slotMs',
    'startMs',
    'bootMs',
    'exitCode',
    'bytes',
    'entries',
  ]) {
    const value = fields[name]
    if (typeof value === 'number' && Number.isSafeInteger(value)) record[name] = value
  }
  for (const name of [
    'isSubAgent',
    'suppressed',
    'resumeRequested',
    'resumeNotFound',
    'settingsDirFound',
    'self',
    'urgent',
    'written',
  ]) {
    if (typeof fields[name] === 'boolean') record[name] = fields[name]
  }
  // Raw conversation ids never enter the file — only their stable refs.
  for (const [name, ref] of [
    ['resumeConversationId', 'resumeRef'],
    ['resolvedConversationId', 'resolvedRef'],
    ['conversationId', 'conversationRef'],
    ['previousConversationId', 'previousRef'],
  ] as const) {
    const value = fields[name]
    if (typeof value === 'string' && value.length > 0) record[ref] = conversationRef(value)
  }
  if (typeof fields.requestKind === 'string' && REQUEST_KINDS.has(fields.requestKind)) {
    record.requestKind = fields.requestKind
  }
  if (typeof fields.requestEnd === 'string' && REQUEST_ENDS.has(fields.requestEnd))
    record.requestEnd = fields.requestEnd
  if (typeof fields.settingsDirSource === 'string' && SETTINGS_DIR_SOURCES.has(fields.settingsDirSource)) {
    record.settingsDirSource = fields.settingsDirSource
  }
  if (typeof fields.idSource === 'string' && ID_SOURCES.has(fields.idSource)) record.idSource = fields.idSource
  if (typeof fields.tool === 'string' && ACCESS_TOOLS.has(fields.tool)) record.tool = fields.tool
  if (typeof fields.outcome === 'string' && ACCESS_OUTCOMES.has(fields.outcome)) record.outcome = fields.outcome
  if (event === 'db_requests_dedupe' && typeof fields.status === 'string' && DEDUPE_STATUSES.has(fields.status)) {
    record.status = fields.status
  }
  if (typeof fields.engine === 'string' && ENGINE_ID.test(fields.engine)) record.engine = fields.engine
  if (typeof fields.continuation === 'string' && CONTINUATIONS.has(fields.continuation))
    record.continuation = fields.continuation
  if (typeof fields.delivery === 'string' && DELIVERIES.has(fields.delivery)) record.delivery = fields.delivery
  if (typeof fields.fallback === 'string' && FALLBACKS.has(fields.fallback)) record.fallback = fields.fallback
  if (event === 'bridge_command') {
    if (typeof fields.command === 'string' && BRIDGE_COMMANDS.has(fields.command)) record.command = fields.command
    if (typeof fields.cause === 'string' && BRIDGE_CAUSES.has(fields.cause)) record.cause = fields.cause
  }
  // No queue, handles or timer survive a write. Low-frequency lifecycle writes
  // are synchronous so a normal process exit cannot lose a queued termination.
  try {
    const directory = process.env.BRIDGE_LIFECYCLE_LOG_DIR || path.join(process.cwd(), 'logs', 'lifecycle')
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
    const file = path.join(directory, 'lifecycle.jsonl')
    const line = JSON.stringify(record) + '\n'
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    if (size + Buffer.byteLength(line) > LIFECYCLE_FILE_BYTES) {
      fs.rmSync(`${file}.${LIFECYCLE_BACKUPS}`, { force: true })
      for (let n = LIFECYCLE_BACKUPS - 1; n >= 0; n--) {
        const from = n ? `${file}.${n}` : file
        try {
          fs.renameSync(from, `${file}.${n + 1}`)
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      }
    }
    fs.appendFileSync(file, line, { mode: 0o600 })
  } catch {
    // Report only a fixed outcome; filesystem errors may contain private paths.
    if (Date.now() - lastWarning >= 60000) {
      lastWarning = Date.now()
      console.warn('[bridge] Lifecycle journal unavailable; lifecycle event omitted')
    }
  }
}
