import {
  beginSubmissionDelivery,
  publishSubmission,
  registerSubmission,
  replaySubmissionReceipt,
  setSubmissionNotice,
} from './submission-receipts'
// ============================================================================
// PTY Session I/O — input/output buffering, debounce, startup auto-responder
// ============================================================================

import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { OutputFlow } from '../server/terminal-output-flow'
import { eventBus } from '../events/bus'
import { debugLog } from '../logging'
import {
  getSessionInputSnapshot,
  setSessionPromptReady,
  submitCoordinatedText,
  whenPromptReady,
  rawInputRefusal,
  writeCoordinatedInput,
} from './session-input-coordinator'
import { inputBudget } from './session-input-budget'
import type { SendOutcome } from './jsonl-replay'
import { needsTerminalDelivery, sessionCliControl } from './session-cli-control'
import { observeSwitchTurn } from './switch-turn'
import { hasPendingTerminalCommand, sessionStartCommand, trackTerminalCommand } from './terminal-command-receipts'
import {
  acknowledgeTurnContext,
  peekTurnContext,
  pendingNativeDelivery,
  releaseTurnContext,
} from '../conversation/conversation'
import type { PrepareSubmission } from './cli-submissions'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import { capabilitiesOf } from '../../shared/engine-capabilities'
import { withContextBlock, withLeadingContextBlock } from '../engine/handoff'
import { peekEffortNote } from './effort-note'
import { peekModelSwitchNote } from './model-switch-note'
import { applyTypedEffort, applyTypedModel } from './typed-effort'
import { deferSessionPublication } from './session-publication'
import { localCommandResponse } from './local-command-responses'
import { componentInvocation } from './user-components'
import { acceptSessionTitle, parseOscSessionTitle, type TitleSource } from './session-title'
import { deriveSessionTitle, parseRenameCommand } from './session-rename'

/** Re-send the session's current title to the attached client (e.g. on reattach or after session:created). */
export function resendSessionTitle(session: PtySession): void {
  if (!session.sessionTitle) return
  sendToClient(session.ws, { type: 'session:title', sessionId: session.id, title: session.sessionTitle })
}

/** Publish a title supplied by an engine or transcript to every session view. */
export function publishSessionTitle(session: PtySession, rawTitle: string, source: TitleSource = 'osc'): void {
  const title = acceptSessionTitle(session, rawTitle, source)
  if (!title) return
  debugLog('Session title detected', { sessionId: session.id, title, source })
  // Persist to session_tokens so the dashboard's Active PTY
  // Sessions table can show a human-readable label even before
  // CLI writes ai-title/custom-title to the JSONL. DuckDB is async —
  // fire-and-forget IIFE so the OSC parse path stays sync.
  if (session.cliConversationId) {
    const convId = session.cliConversationId
    const titleSnapshot = title
    void (async () => {
      try {
        const { getDb } = await import('../stats/database/lifecycle')
        const { withStatsWrite } = await import('../stats/database/write-lock')
        const db = await getDb()
        // Same row the sweeper rewrites — one writer at a time (write-lock.ts).
        await withStatsWrite(() =>
          db.run(`UPDATE session_tokens SET title = ? WHERE session_id = ?`, [titleSnapshot, convId]),
        )
      } catch {
        /* best-effort */
      }
    })()
  }
  // Notify the client of the title change.
  sendToClient(session.ws, { type: 'session:title', sessionId: session.id, title })
  // Emit event for dashboard / tree update
  eventBus.emit('session:updated', {
    sessionId: session.id,
    sessionTitle: title,
    lastActivityAt: session.lastActivityAt.toISOString(),
  })
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const OUTPUT_DEBOUNCE_MS = 8
const OUTPUT_MAX_WAIT_MS = 32
// Bound private batches even when onData fires faster than timers can run.
// 8K UTF-16 units also bound JSON escaping to <50KB per output frame.
const OUTPUT_BATCH_MAX_CHARS = 8192

// CLI prints retry log lines like:
//   "ConnectionRefused · https://api.anthropic.com/v1/messages?beta=true · retry in 529ms (attempt 1/10)"
// We capture every match into the api_errors table for the dashboard
// errors badge + chart. Pattern is intentionally permissive on the
// error-type slug (CLI varies it: ConnectionRefused, Timeout, 429, etc.).
const API_ERROR_RE =
  /([\w\d_-]+)\s*·\s*(https:\/\/api\.anthropic\.com\/[^\s·]+)\s*·\s*retry in (\d+)ms\s*\(attempt\s*(\d+)\/(\d+)\)/g
// Non-retryable fatal errors — CLI prints `API Error: <Type> fetching "<url>"`
// and aborts the turn without a retry-counter line. Without a separate match
// these never make it into api_errors and the dashboard shows 0.
const API_ERROR_FATAL_RE = /API Error:\s*(\w+(?:Error)?)\s+fetching\s+"(https:\/\/api\.anthropic\.com\/[^"]+)"/g

// Dedupe nearby matches — CLI sometimes prints the same retry line
// twice as it redraws the status. Key on (errorType+url+attempt) and
// suppress duplicates within 2 seconds.
const recentErrorKey = new Map<string, number>()
const ERROR_DEDUPE_MS = 2000
// Server-side scrollback snapshot — replayed to clients on
// reconnect/reattach. Bumped from 200/50KB → 5000/500KB to match VSCode's
// `terminal.integrated.persistentSessionScrollback` default. Memory cost
// per active session is bounded; idle sessions get reaped after 30 min
// regardless. The line cap is hit far more often than the byte cap on
// chat-style streams (assistant text rarely exceeds ~80 chars/line).
const OUTPUT_BUFFER_MAX_LINES = 5000
const OUTPUT_BUFFER_MAX_BYTES = 500_000
// Eviction hysteresis: only trim once the buffer is this far past a cap, so the
// O(n) splice runs once per ~slack of output instead of on every chunk.
const OUTPUT_BUFFER_SLACK_LINES = 512
const OUTPUT_BUFFER_SLACK_BYTES = 131_072

// Status-line detection (see attachOutputDebounce). Module-level so they're
// compiled once, not per chunk. SPIN_SCAN (global) locates spinner glyphs in the
// RAW chunk so we ANSI-strip only a small window around the footer status line
// instead of the whole (~5KB full-repaint) chunk on every frame.
// Anchor scan uses only the DISTINCTIVE status glyphs (Braille spinner frames +
// ✳/✻) — NOT '·'/'*', which recur as content/separator chars (the status detail
// itself is "(58s · ↓ …)") and would make the localized scan degenerate to
// dozens of false windows per frame. The CLI status line always leads with one
// of these distinctive glyphs; STATUS_RE below still allows '·'/'*' in the match.
const SPIN_SCAN = /[✳✻⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]/g
const ANSI_STRIP_CSI = /\x1b\[[0-9;?]*[A-Za-z]/g
const ANSI_STRIP_OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const STATUS_RE = /[·*✳✻⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏]\s*([A-Za-zА-Яа-я][A-Za-zА-Яа-я ]{2,30}[…])\s*\(([^)]{2,80})\)/
const OSC_TITLE_RE = /\x1b\](?:0|2);([^\x07\x1b]+)(?:\x07|\x1b\\)/
const STATUS_WINDOW = 400 // bytes stripped around a spinner glyph (status ≤ ~120 rendered)

// Throttle session:updated emits for PTY input (max 1 per 2 sec per session)
const lastInputEmit = new Map<string, number>()
const INPUT_EMIT_INTERVAL = 2000

/** Drop a session's input-throttle bookkeeping. Called from cleanupSession so
 *  this module Map doesn't grow unbounded over the whole process lifetime
 *  (one stale entry per session ever created). */
export function clearInputThrottle(sessionId: string): void {
  lastInputEmit.delete(sessionId)
}

// ---------------------------------------------------------------------------
// Send helper (shared)
// ---------------------------------------------------------------------------

// Hard cap on a single connection's outbound buffer. A stalled or slow client
// (dead socket not yet detected, or a genuinely slow link) would otherwise let
// the streaming/JSONL firehose grow ws.bufferedAmount without bound → a server
// OOM that kills EVERY session on the box. Past the cap we DROP the frame:
// streaming self-heals (boundary snapshots + the JSONL watcher re-deliver), and
// dropping one connection's frames is far better than crashing the process.
export const WS_SEND_MAX_BUFFER = 16 * 1024 * 1024 // 16 MB

export function sendToClient(ws: WS, msg: Record<string, unknown>): boolean {
  return trySendToClient(ws, msg) === 'sent'
}

/** Outcome of one guarded send. `oversized` = the frame alone exceeds the
 *  per-connection cap, so waiting for drain can never make it fit — callers
 *  that redeliver must split or replace it instead of retrying. */
export type { SendOutcome } from './jsonl-replay'

const UNCOMPRESSED_TYPES: ReadonlySet<string> = new Set([
  'session:output',
  'streaming:delta',
  'streaming:status',
  'session:activity',
  'session:submission',
])

export function trySendToClient(ws: WS, msg: Record<string, unknown>): SendOutcome {
  if (ws.readyState !== 1 /* WS.OPEN */) return 'closed'
  // Checked BEFORE serialising: a congested socket costs no JSON.stringify.
  if ((ws.bufferedAmount ?? 0) > WS_SEND_MAX_BUFFER) return 'backpressured'
  // Guard the widest chokepoint: JSON.stringify throws on a circular/BigInt value
  // (a malformed synthesized entry) and ws.send can throw on a racing socket
  // state. Many callers run inside pty.onData / setTimeout / onExit callbacks
  // where a throw would escape to uncaughtException — dropping this one frame is
  // always better than that.
  let frame: string
  try {
    frame = JSON.stringify(msg)
  } catch {
    // Unserialisable now means unserialisable forever: never a retry case.
    return 'oversized'
  }
  const bytes = Buffer.byteLength(frame, 'utf8')
  if (bytes > WS_SEND_MAX_BUFFER) return 'oversized'
  if ((ws.bufferedAmount ?? 0) + bytes > WS_SEND_MAX_BUFFER) return 'backpressured'
  const deferred = deferSessionPublication(msg.sessionId, bytes, () => {
    // Re-enter the normal guards after rollback; retain an immutable frame.
    trySendToClient(ws, JSON.parse(frame))
  })
  if (deferred) return 'sent'
  try {
    // Live terminal and token-stream frames are frequent and short-lived:
    // compressing them cost the main thread more than any other WS work
    // under load (permessage-deflate). One-shot payloads (transcript entries,
    // snapshots, replays) stay compressed.
    ws.send(frame, { compress: !UNCOMPRESSED_TYPES.has(msg.type as string) })
    observeSwitchTurn(msg)
    return 'sent'
  } catch {
    return 'closed'
  }
}

/** Replay/sync high-water mark: bulk history is only sent while the socket's
 *  outbound buffer is below this, leaving the rest of the cap to live traffic. */
export const REPLAY_HIGH_WATER = 4 * 1024 * 1024

export function socketWritable(ws: WS): boolean {
  return ws.readyState === 1 && (ws.bufferedAmount ?? 0) <= REPLAY_HIGH_WATER
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/**
 * Write PTY stdin data.
 */
export function writeInputToSession(session: PtySession, data: string): boolean {
  // Отдаёт, ЛЕГЛА ли запись. Молчаливый возврат на неживом PTY приводил к
  // тому, что смена модели рапортовалась успешной, даже когда команду никто
  // не получил (INC-2026-0053).
  if (session.state !== 'running') return false
  session.lastActivityAt = new Date()
  // Non-PTY engines (codex app-server) own their input; see SessionAgentInput.
  if (session.agentInput) return session.agentInput.input(data)
  // Keys held while a message is typed share the session's input budget;
  // beyond it they are refused with the reason, never held silently.
  const refused = rawInputRefusal(session, data)
  if (refused) {
    sendToClient(session.ws, { type: 'session:error', error: refused, fatal: false })
    return false
  }
  if (data.includes('\x03')) {
    // Remove queued deliveries before cancelling the active coordinator lease:
    // its completion callback immediately wakes the next item.
    for (const task of terminalQueues.get(session)?.tasks.splice(0) ?? []) task.cancel()
  }
  if (data === '\x03' && sessionCliControl(session)?.interrupt()) return true
  sessionCliControl(session)?.rawInput(data)
  // Every Ctrl+C that reaches the CLI (Stop, Esc, the host's interrupt
  // command, a key typed in the native console) is the user's interrupt.
  if (data.includes('\x03')) session.onUserInterrupt?.()
  const late = writeCoordinatedInput(session, data)
  if (late) {
    sendToClient(session.ws, { type: 'session:error', error: late, fatal: false })
    return false
  }

  // Ctrl+C (\x03) is the user's interrupt (Stop button / Esc → sendInput). The
  // CLI aborts the turn but fires NO Stop hook (it didn't "finish"), so the
  // deterministic hook-driven working state — now authoritative over the OSC
  // idle fallback on the client — would stay stuck "working" (spinner + Stop
  // button never clear). Push an authoritative idle so the chat activity
  // indicator AND the native session-row dot both clear immediately on interrupt.
  if (data.includes('\x03') && !sessionCliControl(session)?.authoritative()) {
    // An interrupt restores idle UI, but cannot establish that a starting CLI
    // has installed its input handler. Only a real prompt can open that gate.
    if (getSessionInputSnapshot(session).promptObserved) setSessionPromptReady(session, true)
    sendToClient(session.ws, {
      type: 'session:activity',
      sessionId: session.id,
      rawTitle: '',
      isWorking: false,
      hookDriven: true,
      promptReady: true,
      waiting: false,
    })
  }

  // Throttled emit to update dashboard idle timer
  const now = Date.now()
  const last = lastInputEmit.get(session.id) || 0
  if (now - last > INPUT_EMIT_INTERVAL) {
    lastInputEmit.set(session.id, now)
    eventBus.emit('session:updated', {
      sessionId: session.id,
      mcpCallCount: session.mcpCallCount,
      inputCount: session.inputCount,
      mcpInitialized: session.mcpInitialized,
      mcpLastError: session.mcpLastError,
      lastActivityAt: session.lastActivityAt.toISOString(),
    })
  }
  return true
}

/**
 * Submit a full user message through the per-session input coordinator:
 *   1. Clear the current line, then send the bracketed-paste envelope (with any
 *      bare CR normalized to LF so it never commits mid-paste).
 *   2. Subscribe to PTY output. Every chunk pushes a 80ms "quiet" timer
 *      forward. The first 80ms of silence after the paste write means the
 *      CLI has finished rendering the paste echo / input-buffer redraw →
 *      send exactly one CR.
 *   3. A hard ceiling of 2000ms guarantees an eventual Enter if no echo arrives.
 *      Raw input and additional submissions stay serialized around this unit.
 */
export function submitTextToSession(session: PtySession, text: string, submissionId?: string, context?: unknown): void {
  if (submissionId) registerSubmission(session, submissionId, text, context)
  const pendingHistory = !!session.conversation && pendingNativeDelivery(session.conversation)
  if (session.state !== 'running' || pendingHistory) {
    // Without a receipt the client keeps its optimistic Queued bubble forever.
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: pendingHistory
          ? 'Native continuation is pending; this message was not delivered. Resume the conversation to retry.'
          : 'Session is not running; this message was not delivered.',
        createdAt: Date.now(),
      })
    return
  }
  session.lastActivityAt = new Date()
  if (submissionId && replaySubmissionReceipt(session, submissionId)) return
  if (localCommandResponse(session, text, submissionId)) {
    // The optimistic composer hid readiness, but no line reached this CLI.
    // Reassert the driver's current state, including a busy turn or dialog.
    sessionCliControl(session)?.snapshot()
    return
  }
  // From here on Bridge holds the message until it reaches the CLI (a gate,
  // a queue, a prompt that has not come): it takes its place in the session's
  // input budget first, or goes back to its sender with the reason.
  if (submissionId) {
    const refused = inputBudget(session).hold(submissionId, text)
    if (refused) {
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        warning: refused,
        createdAt: Date.now(),
      })
      return
    }
  }
  // Messages sent while the first turn waits for the CLI keep their order.
  const gate = firstTurnGates.get(session)
  if (gate) {
    void gate.then(() => submitTextToSession(session, text, submissionId))
    return
  }
  // A local status read consumes neither a turn nor its pending handoff.
  if (session.agentInput?.showStatus && text.trim() === '/status') {
    if (submissionId) beginSubmissionDelivery(session, submissionId)
    session.agentInput.showStatus(text, submissionId)
    return
  }
  let deliveryText: string
  let invocation: ReturnType<typeof componentInvocation>
  try {
    invocation = componentInvocation(session, text)
    deliveryText = invocation?.input ?? text
    if (invocation?.notice && submissionId) setSubmissionNotice(session, submissionId, invocation.notice)
  } catch (error) {
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        createdAt: Date.now(),
        warning: error instanceof Error ? error.message : String(error),
      })
    return
  }
  // The first turn of an engine that joined the conversation carries the
  // history as a hidden block (conversation/conversation.ts, handoff.ts).
  // Receipts keep the user's own text: it is the client's submission
  // identity (the browser workspace persists it with its digest), and the
  // block is the engine's input only.
  // A typed `/effort <level>` is the selector's live change (typed-effort.ts);
  // a live `/effort` since the last message adds the current level (effort-note.ts).
  applyTypedEffort(session, text, (msg) => sendToClient(session.ws, msg))
  // A typed `/model <name>` stays the CLI's own (typed-effort.ts applyTypedModel).
  applyTypedModel(session, text, (msg) => sendToClient(session.ws, msg))
  // Antigravity CLI rejects bare `/rename` with an error ("Please provide a new
  // name for the conversation."). Derive a title from the conversation and
  // forward `/rename <title>` so the magic-wand button and bare `/rename` work
  // like Claude without surfacing a CLI error.
  if (capabilitiesOf(session.engine)?.bareRenameRejected === true && !invocation) {
    const rename = parseRenameCommand(deliveryText)
    if (rename) {
      const explicit = Boolean(rename.name)
      const targetTitle = rename.name || deriveSessionTitle(session)
      if (targetTitle) {
        deliveryText = `/rename ${targetTitle}`
        // Explicit `/rename <name>` locks custom precedence; bare `/rename` uses
        // `ai` rank so agy's own regenerated title can still refine it later.
        publishSessionTitle(session, targetTitle, explicit ? 'custom' : 'ai')
        if (explicit) (session as PtySession & { onCustomTitle?: (t: string) => void }).onCustomTitle?.(targetTitle)
      }
    }
  }
  // A slash command goes to the CLI, not to the model: with the block after it
  // the CLI reads a prompt (agy answered "/compact" + history as a turn, live
  // 02.12) or command arguments, so the history waits for the next message.
  // A user command expanded for the model is a message, not a CLI command.
  const command = !invocation && TERMINAL_COMMAND.test(deliveryText)
  const prepare: PrepareSubmission = () => {
    const ref = session.conversation
    const handoff = ref && !command ? peekTurnContext(ref, submissionId) : null
    const note = peekEffortNote(session, deliveryText)
    const switchNote = peekModelSwitchNote(session, deliveryText)
    const blocks = [handoff, note?.text ?? null, switchNote?.text ?? null].filter((b): b is string => !!b)
    const context = blocks.length ? blocks.reduce((acc, next) => withContextBlock(acc, next)) : null
    // An expanded command keeps one hidden region before the user's text, so
    // the chat strips it as one block (webview shared/bridge-context.ts).
    const input = invocation
      ? context
        ? withLeadingContextBlock(text, withContextBlock(invocation.block, context))
        : invocation.input
      : context
        ? withContextBlock(deliveryText, context)
        : deliveryText
    return {
      text: input,
      accepted: () => {
        if (ref && handoff) acknowledgeTurnContext(ref, handoff, submissionId)
        note?.accepted()
        switchNote?.accepted()
      },
      released: () => {
        if (ref && submissionId) releaseTurnContext(ref, submissionId)
      },
    }
  }
  if (session.conversation && !command && peekTurnContext(session.conversation)) {
    // A multi-line paste needs the CLI's prompt up (see whenPromptReady).
    if (!session.agentInput && !sessionCliControl(session) && !getSessionInputSnapshot(session).promptReady) {
      const ready = whenPromptReady(session, FIRST_TURN_PROMPT_WAIT_MS).then(() => {
        firstTurnGates.delete(session)
        deliverText(session, text, submissionId, prepare, deliveryText)
      })
      firstTurnGates.set(session, ready)
      return
    }
    return deliverText(session, text, submissionId, prepare, deliveryText)
  }
  deliverText(session, text, submissionId, prepare, deliveryText)
}

/** A joining Claude session's first turn waits at most this long for the prompt. */
const FIRST_TURN_PROMPT_WAIT_MS = 10_000
const firstTurnGates = new WeakMap<PtySession, Promise<void>>()

// Commands share one completion observer, including sessions without a mod.
const terminalQueues = new WeakMap<
  PtySession,
  { tasks: Array<{ run: () => void; cancel: () => void }>; active: boolean; closed: boolean }
>()
/** Stop the outer queue before coordinator callbacks can wake its next item. */
export function closeTerminalQueue(session: PtySession): void {
  const queue = terminalQueues.get(session)
  if (!queue || queue.closed) return
  queue.closed = true
  for (const task of queue.tasks.splice(0)) task.cancel()
}
function enqueueTerminal(session: PtySession, task: (done: () => void) => void, cancel: () => void): void {
  let queue = terminalQueues.get(session)
  if (!queue) terminalQueues.set(session, (queue = { tasks: [], active: false, closed: false }))
  if (queue.closed) return cancel()
  const pump = () => {
    if (queue.closed || queue.active || !queue.tasks.length) return
    if (session.state === 'running' && hasPendingTerminalCommand(session)) {
      setTimeout(pump, 100).unref?.()
      return
    }
    queue.active = true
    queue.tasks.shift()!.run()
  }
  queue.tasks.push({
    cancel,
    run: () =>
      task(() => {
        queue.active = false
        pump()
      }),
  })
  pump()
}

function deliverText(
  session: PtySession,
  text: string,
  submissionId: string | undefined,
  prepare: PrepareSubmission,
  deliveryText = text,
): void {
  if (session.state !== 'running' || (session.conversation && pendingNativeDelivery(session.conversation)))
    return submitTextToSession(session, text, submissionId)
  if (session.agentInput) {
    if (submissionId) beginSubmissionDelivery(session, submissionId)
    const prepared = prepare()
    session.agentInput.submit(prepared.text, submissionId, text, prepared.accepted)
    return
  }
  if (sessionCliControl(session)?.submit(deliveryText, submissionId, text, prepare)) return
  // A command, mention or attachment path goes through the terminal by design;
  // the client warns only when delivery fell back for another reason.
  if (submissionId) {
    const createdAt = Date.now()
    publishSubmission(session, {
      type: 'session:submission',
      sessionId: session.id,
      id: submissionId,
      text,
      state: 'sending',
      cancelable: false,
      ...(needsTerminalDelivery(deliveryText) ? {} : { warning: 'Using native terminal delivery for this message.' }),
      createdAt,
    })
  }
  const cancelled = () => {
    if (submissionId)
      publishSubmission(session, {
        type: 'session:submission',
        sessionId: session.id,
        id: submissionId,
        text,
        state: 'cancelled',
        cancelable: false,
        rejected: true,
        warning: 'Not sent: terminal delivery was cancelled.',
        createdAt: Date.now(),
      })
  }
  enqueueTerminal(
    session,
    (done) => {
      if (session.state !== 'running') {
        submitTextToSession(session, text, submissionId)
        done()
        return
      }
      submitCoordinatedText(
        session,
        deliveryText,
        (sent, boundary) => {
          // Typed into the CLI (or dropped): Bridge no longer holds it.
          if (submissionId) inputBudget(session).settle(submissionId)
          if (sent && submissionId)
            trackTerminalCommand(session, submissionId, deliveryText, Date.now(), undefined, undefined, boundary)
          if (submissionId && (!sent || !sessionStartCommand(deliveryText, session)))
            publishSubmission(session, {
              type: 'session:submission',
              sessionId: session.id,
              id: submissionId,
              text,
              state: sent ? 'fallback' : 'cancelled',
              cancelable: false,
              ...(sent
                ? { committed: true }
                : { rejected: true, warning: 'Not sent: terminal delivery was declined.' }),
              createdAt: Date.now(),
            })
          done()
        },
        prepare,
      )
    },
    cancelled,
  )
}

/**
 * Resize PTY terminal.
 */
export function resizeSessionTerminal(session: PtySession, cols: number, rows: number): void {
  if (session.state !== 'running') return
  session.pty.resize(Math.max(1, cols), Math.max(1, rows))
  // A real client resize = a console is visibly attached (the idle-console
  // shrink uses this heartbeat). Record it and undo any prior shrink; the CLI
  // full-repaints at the restored size on the SIGWINCH this resize just fired.
  session.lastResizeAt = Date.now()
  session.consoleShrunk = false
}

// ---------------------------------------------------------------------------
// Startup auto-responder
// ---------------------------------------------------------------------------

/**
 * Auto-respond to interactive startup prompts.
 * Watches PTY output for known prompts and sends Enter/selection.
 * Self-disables after startup is complete (main prompt appears or timeout).
 */
export function attachStartupAutoResponder(session: PtySession): void {
  let accumulated = ''
  let disposed = false
  let respondCount = 0

  // Auto-disable after 30 seconds (startup should be done by then)
  const timeout = setTimeout(() => {
    disposed = true
  }, 30_000)

  const disposable = session.pty.onData((data: string) => {
    if (disposed) return
    accumulated += data

    // "Enter to confirm" → trust folder prompt, send Enter
    if (accumulated.includes('Enter to confirm')) {
      respondCount++
      debugLog('Auto-responding to trust prompt', { sessionId: session.id })
      setTimeout(() => {
        if (session.state === 'running') {
          writeInputToSession(session, '\r')
        }
      }, 200)
      accumulated = ''
    }

    // Effort level prompt — "Use high effort" — send Enter (option 1 selected)
    if (accumulated.includes('Use high effort') || accumulated.includes('Use medium effort')) {
      respondCount++
      debugLog('Auto-responding to effort prompt', { sessionId: session.id })
      setTimeout(() => {
        if (session.state === 'running') {
          writeInputToSession(session, '\r')
        }
      }, 200)
      accumulated = ''
    }

    // Main prompt appeared (> or ❯) — startup is done, stop watching
    // Also stop after 3 auto-responses to prevent infinite loops
    if (respondCount >= 3 || accumulated.includes('\n> ') || accumulated.includes('\n❯ ')) {
      disposed = true
      clearTimeout(timeout)
      disposable.dispose()
    }

    // Keep buffer reasonable
    if (accumulated.length > 4096) {
      accumulated = accumulated.slice(-2048)
    }
  })
}

// ---------------------------------------------------------------------------
// Output debounce + OSC title / activity parsing
// ---------------------------------------------------------------------------

export function attachOutputDebounce(session: PtySession): void {
  session.outputDebounce?.dispose()
  let disposed = false
  let outputBuffer = ''
  let trailTimer: ReturnType<typeof setTimeout> | null = null
  let maxTimer: ReturnType<typeof setTimeout> | null = null
  // The CLI waits while the client has not drawn what was sent to it (the same
  // flow as the admin console). One count per connection: a new client starts
  // from zero, and a CLI paused for the old one runs again.
  const pty = session.pty
  let flow: OutputFlow | null = null
  let flowWs: WS | null = null
  function endFlow() {
    const paused = flow?.isPaused
    flow?.dispose()
    flow = null
    flowWs = null
    if (!paused) return
    try {
      pty.resume()
    } catch {
      /* exited */
    }
  }
  function flowFor(ws: WS): OutputFlow {
    if (flow && flowWs === ws) return flow
    endFlow()
    flowWs = ws
    flow = new OutputFlow({
      buffered: () => ws.bufferedAmount ?? 0,
      pause: () => pty.pause(),
      resume: () => {
        if (!disposed) pty.resume()
      },
    })
    return flow
  }

  function flush() {
    if (trailTimer) {
      clearTimeout(trailTimer)
      trailTimer = null
    }
    if (maxTimer) {
      clearTimeout(maxTimer)
      maxTimer = null
    }
    const batch = outputBuffer
    outputBuffer = ''
    if (batch && !session.detachedAt && !disposed) {
      const current = flowFor(session.ws)
      // `total` names the end of this frame in the connection's count; the
      // client reports the end of what it has drawn (session:drawn).
      if (sendToClient(session.ws, { type: 'session:output', data: batch, total: current.sentTotal + batch.length }))
        current.noteSent(batch.length)
    }
  }

  function reset() {
    outputBuffer = ''
    flush()
    endFlow()
  }

  session.outputDebounce = {
    reset,
    taken(total: unknown) {
      if (!disposed && flowWs === session.ws) flow?.noteTaken(total)
    },
    dispose() {
      if (disposed) return
      disposed = true
      reset()
      subscription.dispose()
    },
  }

  const subscription = session.pty.onData((data: string) => {
    if (disposed) return
    sessionCliControl(session)?.output()
    sessionCliControl(session)?.parser.feed(data)

    // Capture Anthropic API retry errors from the output stream — they
    // surface in CLI's terminal output well before any JSONL entry, so
    // intercepting here gives near-realtime error counts. We strip ANSI
    // and run the regex only when the chunk actually mentions
    // "anthropic" — typical chat streams skip the work entirely.
    if (data.includes('anthropic.com')) {
      const plain = data.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')

      const recordError = (
        errorType: string,
        url: string,
        retryMs: number,
        attempt: number,
        maxAttempts: number,
        raw: string,
      ): void => {
        const dedupeKey = `${errorType}|${url}|${attempt}|${session.id}`
        const now = Date.now()
        const last = recentErrorKey.get(dedupeKey) ?? 0
        if (now - last < ERROR_DEDUPE_MS) return
        recentErrorKey.set(dedupeKey, now)
        if (recentErrorKey.size > 1000) {
          const oldest = recentErrorKey.keys().next().value
          if (oldest) recentErrorKey.delete(oldest)
        }
        const ts = new Date().toISOString()
        const userName = session.userName
        const sessionId = session.cliConversationId
        void (async () => {
          try {
            const db = await (await import('../stats/database/lifecycle')).getDb()
            await db.run(
              `INSERT INTO api_errors (timestamp, session_id, user_name, error_type, url, attempt, max_attempts, retry_ms, raw)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [ts, sessionId, userName, errorType, url, attempt, maxAttempts, retryMs, raw],
            )
          } catch {
            /* best-effort */
          }
        })()
      }

      let m: RegExpExecArray | null
      const re = new RegExp(API_ERROR_RE.source, 'g')
      while ((m = re.exec(plain)) !== null) {
        recordError(m[1] ?? 'Unknown', m[2] ?? '', Number(m[3] ?? 0), Number(m[4] ?? 0), Number(m[5] ?? 0), m[0] ?? '')
      }
      // Fatal (non-retryable) errors — single occurrence, no retry counter.
      const reFatal = new RegExp(API_ERROR_FATAL_RE.source, 'g')
      while ((m = reFatal.exec(plain)) !== null) {
        recordError(m[1] ?? 'Unknown', m[2] ?? '', 0, 0, 0, m[0] ?? '')
      }
    }

    // Fast path: chunks with no ESC byte (most token-by-token streams) skip
    // the strip+regex passes entirely. Even the cheapest regex sets up
    // capture state per chunk, and CLI emits 50+ chunks/s during a stream.
    const hasEsc = data.indexOf('\x1b') !== -1
    let statusText: string | undefined
    let oscMatch: RegExpMatchArray | null = null

    if (hasEsc) {
      // Localized status scan. The CLI status line ("* Shenaniganing… (58s · ↓
      // 219 tokens)") lives in the terminal body (not the OSC title) and carries
      // a spinner glyph. Instead of ANSI-stripping the whole ~5KB chunk on every
      // frame, find spinner glyphs in the RAW chunk (a cheap char scan) and
      // strip+match only a small window around each — from the LAST (footer)
      // backward, since the status is the last/only spinner. Same STATUS_RE, same
      // result, a fraction of the strip work.
      const spinIdx: number[] = []
      let sp: RegExpExecArray | null
      SPIN_SCAN.lastIndex = 0
      while ((sp = SPIN_SCAN.exec(data)) !== null) spinIdx.push(sp.index)
      for (let k = spinIdx.length - 1; k >= 0; k--) {
        const plain = data
          .slice(spinIdx[k]!, spinIdx[k]! + STATUS_WINDOW)
          .replace(ANSI_STRIP_CSI, '')
          .replace(ANSI_STRIP_OSC, '')
        const statusMatch = plain.match(STATUS_RE)
        if (statusMatch) {
          statusText = `${statusMatch[1]!.trim()} (${statusMatch[2]!.trim()})`
          break
        }
      }
      if (statusText && statusText !== session.lastStatusText) {
        session.lastStatusText = statusText
        // Emit a standalone activity event so the UI stays in sync even when the
        // OSC title hasn't changed (CLI updates OSC less often than the status
        // line, so without this the spinner text freezes on old data).
        if (!sessionCliControl(session)?.authoritative())
          sendToClient(session.ws, {
            type: 'session:activity',
            sessionId: session.id,
            rawTitle: statusText,
            isWorking: true,
          })
      }

      // OSC title — only run the regex when the chunk actually contains an
      // OSC introducer byte. Skips the whole branch on plain text streams.
      if (data.indexOf('\x1b]') !== -1) {
        oscMatch = data.match(OSC_TITLE_RE)
      }
    }
    if (oscMatch) {
      const rawOscTitle = (oscMatch[1] ?? '').trim()

      // Send activity status to the client on every OSC (spinner detection)
      // Spinner chars: Braille dots (⠂⠒⠴⠦ etc.), ✳ = idle, › = prompt ready
      const isWorking = !!rawOscTitle && !rawOscTitle.startsWith('✳') && !rawOscTitle.startsWith('›')
      // Prefer the live CLI status line ("Shenaniganing… (58s · ↓ 219 tokens)")
      // when present — it's what the user sees in-terminal. Fall back to OSC title.
      const reportedTitle = isWorking ? (statusText ?? session.lastStatusText ?? rawOscTitle) : rawOscTitle
      if (!sessionCliControl(session)?.authoritative())
        sendToClient(session.ws, {
          type: 'session:activity',
          sessionId: session.id,
          rawTitle: reportedTitle,
          isWorking,
        })

      const parsedTitle = parseOscSessionTitle(rawOscTitle)
      if (parsedTitle) {
        publishSessionTitle(session, parsedTitle, 'osc')
      }
    }

    // Also push to session outputBuffer for snapshot on user input. Byte total
    // is tracked incrementally — the old code re-summed the whole ≤5000-line
    // buffer on EVERY chunk, and the CLI TUI repaints many chunks/sec, so at N
    // sessions that alone burned a core (25× worse since the 200→5000 bump).
    const lines = data.split('\n')
    // Push line-by-line — NEVER `push(...lines)`: spreading a big chunk's lines
    // (a `cat` of a large file, a base64 blob) into call args throws
    // `RangeError: Maximum call stack size exceeded` past ~100k args, which would
    // escape the pty.onData callback to uncaughtException.
    // Every console arrives in arbitrary chunks (a TUI repaint, a reply that
    // streams mid-line), and the reattach replay joins entries with '\n': the
    // first piece of a chunk continues the previous entry, so the replay
    // equals the stream for every engine.
    let first = 0
    if (session.outputBuffer.length > 0) {
      session.outputBuffer[session.outputBuffer.length - 1] += lines[0]!
      session.outputBufferBytes += lines[0]!.length
      first = 1
    }
    for (let i = first; i < lines.length; i++) {
      const line = lines[i]!
      session.outputBuffer.push(line)
      session.outputBufferBytes += line.length
    }
    // Evict oldest only past cap+slack → the O(n) splice runs once per ~slack of
    // output, not every chunk (active sessions sit AT the cap). One pass trims
    // back to both caps, updating the running byte counter as it drops lines.
    if (
      session.outputBuffer.length > OUTPUT_BUFFER_MAX_LINES + OUTPUT_BUFFER_SLACK_LINES ||
      session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES + OUTPUT_BUFFER_SLACK_BYTES
    ) {
      let drop = 0
      const n = session.outputBuffer.length
      while (
        drop < n - 1 &&
        (n - drop > OUTPUT_BUFFER_MAX_LINES || session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES)
      ) {
        session.outputBufferBytes -= session.outputBuffer[drop]!.length
        drop++
      }
      if (drop > 0) session.outputBuffer.splice(0, drop)
      // A console that writes no line break keeps growing its last entry:
      // the ring keeps only that entry's newest bytes, as it keeps the newest lines.
      const last = session.outputBuffer.length - 1
      const tail = session.outputBuffer[last]!
      if (session.outputBufferBytes > OUTPUT_BUFFER_MAX_BYTES && tail.length > OUTPUT_BUFFER_MAX_BYTES) {
        session.outputBuffer[last] = tail.slice(tail.length - OUTPUT_BUFFER_MAX_BYTES)
        session.outputBufferBytes -= tail.length - OUTPUT_BUFFER_MAX_BYTES
      }
    }

    // Detached output is recovered only through the bounded ring and the
    // explicit resize resync in reattachSession, never a private backlog.
    if (session.detachedAt || session.ws.readyState !== 1) {
      reset()
      return
    }
    for (let offset = 0; offset < data.length;) {
      if (outputBuffer.length >= OUTPUT_BATCH_MAX_CHARS) flush()
      let end = Math.min(data.length, offset + OUTPUT_BATCH_MAX_CHARS - outputBuffer.length)
      // Keep a surrogate pair together when splitting a large chunk.
      if (end < data.length && /[\uD800-\uDBFF]/.test(data[end - 1]!)) end--
      if (end === offset) {
        flush()
        continue
      }
      outputBuffer += data.slice(offset, end)
      offset = end
    }
    if (trailTimer) clearTimeout(trailTimer)
    trailTimer = setTimeout(flush, OUTPUT_DEBOUNCE_MS)
    if (!maxTimer) {
      maxTimer = setTimeout(flush, OUTPUT_MAX_WAIT_MS)
    }
  })
}
