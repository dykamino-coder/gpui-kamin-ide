import { submitTextToSession } from './session-submit'
export { submitTextToSession } from './session-submit'
import { startupAutoResponse } from './startup-auto-response'
import { disposePtyWork } from './pty-work'
import { encodeClientFrame } from './session-wire'
import { beginSubmissionDelivery, publishSubmission } from './submission-receipts'
import { acceptsInput, closePrompt } from './prompt-wait'
import { measuredOutput } from './chunk-stats'
import type { WebSocket as WS } from 'ws'
import type { PtySession } from '../types/pty'
import { OutputFlow } from '../server/terminal-output-flow'
import { eventBus } from '../events/bus'
import { debugLog } from '../logging'
import {
  getSessionInputSnapshot,
  setSessionPromptReady,
  submitCoordinatedText,
  rawInputRefusal,
  writeCoordinatedInput,
} from './session-input-coordinator'
import { inputBudget } from './session-input-budget'
import type { SendOutcome } from './jsonl-replay'
import { needsTerminalDelivery, sessionCliControl } from './session-cli-control'
import { observeSwitchTurn } from './switch-turn'
import { hasPendingTerminalCommand, sessionStartCommand, trackTerminalCommand } from './terminal-command-receipts'
import { pendingNativeDelivery } from '../conversation/conversation'
import type { PrepareSubmission } from './cli-submissions'
import { deferSessionPublication } from './session-publication'
import { acceptSessionTitle, parseOscSessionTitle, type TitleSource } from './session-title'
import { registeredTimers } from '../utils/registered-timers'
import { onInputActivity } from './input-activity'
import { sessionPolicyChanged } from './session-policy'
import { onSocketWritable, socketWriteCompleted } from '../utils/socket-writes'
const { clearTimeout, setTimeout } = registeredTimers('core.pty.session-io')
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
  // CLI writes ai-title/custom-title to the JSONL. DuckDB is async вЂ”
  // fire-and-forget IIFE so the OSC parse path stays sync.
  if (session.cliConversationId) {
    const convId = session.cliConversationId
    const titleSnapshot = title
    void (async () => {
      try {
        const { getDb } = await import('../stats/database/lifecycle')
        const { withStatsWrite } = await import('../stats/database/write-lock')
        const db = await getDb()
        // Same row the sweeper rewrites вЂ” one writer at a time (write-lock.ts).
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
import {
  OUTPUT_DEBOUNCE_MS,
  OUTPUT_MAX_WAIT_MS,
  OUTPUT_BATCH_MAX_CHARS,
  API_ERROR_RE,
  API_ERROR_FATAL_RE,
  recentErrorKey,
  ERROR_DEDUPE_MS,
  OUTPUT_BUFFER_MAX_LINES,
  OUTPUT_BUFFER_MAX_BYTES,
  OUTPUT_BUFFER_SLACK_LINES,
  OUTPUT_BUFFER_SLACK_BYTES,
  SPIN_SCAN,
  ANSI_STRIP_CSI,
  ANSI_STRIP_OSC,
  STATUS_RE,
  OSC_TITLE_RE,
  STATUS_WINDOW,
} from './session-output-patterns'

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
// the streaming/JSONL firehose grow ws.bufferedAmount without bound в†’ a server
// OOM that kills EVERY session on the box. Past the cap we DROP the frame:
// streaming self-heals (boundary snapshots + the JSONL watcher re-deliver), and
// dropping one connection's frames is far better than crashing the process.
export const WS_SEND_MAX_BUFFER = 16 * 1024 * 1024 // 16 MB

export function sendToClient(ws: WS, msg: Record<string, unknown>): boolean {
  return trySendToClient(ws, msg) === 'sent'
}

/** Outcome of one guarded send. `oversized` = the frame alone exceeds the
 *  per-connection cap, so waiting for drain can never make it fit вЂ” callers
 *  that redeliver must split or replace it instead of retrying. */
export type { SendOutcome } from './jsonl-replay'

const UNCOMPRESSED_TYPES: ReadonlySet<string> = new Set([
  'session:output',
  'streaming:delta',
  'streaming:status',
  'session:activity',
  'session:submission',
])

export function trySendToClient(ws: WS | null, msg: Record<string, unknown>): SendOutcome {
  if (ws?.readyState !== 1 /* WS.OPEN */) return 'closed'
  // Checked BEFORE serialising: a congested socket costs no JSON.stringify.
  if ((ws.bufferedAmount ?? 0) > WS_SEND_MAX_BUFFER) return 'backpressured'
  // Written in the client's submission format; an unsendable frame is logged
  // and is never a retry case. PTY/timer callbacks survive it and racing closure.
  const frame = encodeClientFrame(ws, msg)
  if (frame === 'oversized') return frame
  const bytes = Buffer.byteLength(frame, 'utf8')
  if (bytes > WS_SEND_MAX_BUFFER) return 'oversized'
  if ((ws.bufferedAmount ?? 0) + bytes > WS_SEND_MAX_BUFFER) return 'backpressured'
  const deferred = deferSessionPublication(msg, bytes, () => {
    // Re-enter the normal guards after rollback; retain an immutable frame.
    trySendToClient(ws, JSON.parse(frame))
  })
  if (deferred) return 'sent'
  try {
    // Live terminal and token-stream frames are frequent and short-lived:
    // compressing them cost the main thread more than any other WS work
    // under load (permessage-deflate). One-shot payloads (transcript entries,
    // snapshots, replays) stay compressed.
    ws.send(frame, { compress: !UNCOMPRESSED_TYPES.has(msg.type as string) }, socketWriteCompleted(ws))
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
  // РћС‚РґР°С‘С‚, Р›Р•Р“Р›Рђ Р»Рё Р·Р°РїРёСЃСЊ. РњРѕР»С‡Р°Р»РёРІС‹Р№ РІРѕР·РІСЂР°С‚ РЅР° РЅРµР¶РёРІРѕРј PTY РїСЂРёРІРѕРґРёР» Рє
  // С‚РѕРјСѓ, С‡С‚Рѕ СЃРјРµРЅР° РјРѕРґРµР»Рё СЂР°РїРѕСЂС‚РѕРІР°Р»Р°СЃСЊ СѓСЃРїРµС€РЅРѕР№, РґР°Р¶Рµ РєРѕРіРґР° РєРѕРјР°РЅРґСѓ РЅРёРєС‚Рѕ
  // РЅРµ РїРѕР»СѓС‡РёР» (INC-2026-0053).
  if (!acceptsInput(session)) return false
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

  // Ctrl+C (\x03) is the user's interrupt (Stop button / Esc в†’ sendInput). The
  // CLI aborts the turn but fires NO Stop hook (it didn't "finish"), so the
  // deterministic hook-driven working state вЂ” now authoritative over the OSC
  // idle fallback on the client вЂ” would stay stuck "working" (spinner + Stop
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
 *      CLI has finished rendering the paste echo / input-buffer redraw в†’
 *      send exactly one CR.
 *   3. A hard ceiling of 2000ms guarantees an eventual Enter if no echo arrives.
 *      Raw input and additional submissions stay serialized around this unit.
 */
// Commands share one completion observer, including sessions without a mod.
const terminalQueues = new WeakMap<
  PtySession,
  { tasks: Array<{ run: () => void; cancel: () => void }>; active: boolean; closed: boolean; wake?: () => void }
>()
/** Stop the outer queue before coordinator callbacks can wake its next item. */
export function closeTerminalQueue(session: PtySession): void {
  closePrompt(session)
  const queue = terminalQueues.get(session)
  if (!queue || queue.closed) return
  queue.closed = true
  queue.wake?.()
  for (const task of queue.tasks.splice(0)) task.cancel()
}
function enqueueTerminal(session: PtySession, task: (done: () => void) => void, cancel: () => void): void {
  let queue = terminalQueues.get(session)
  if (!queue) terminalQueues.set(session, (queue = { tasks: [], active: false, closed: false }))
  if (queue.closed) return cancel()
  const pump = () => {
    queue.wake?.()
    queue.wake = undefined
    if (queue.closed || queue.active || !queue.tasks.length) return
    if (session.state === 'running' && hasPendingTerminalCommand(session)) {
      queue.wake = onInputActivity(session, pump)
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

export function deliverText(
  session: PtySession,
  text: string,
  submissionId: string | undefined,
  prepare: PrepareSubmission,
  deliveryText = text,
): void {
  if (!acceptsInput(session) || (session.conversation && pendingNativeDelivery(session.conversation)))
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
      if (!acceptsInput(session)) {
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
  sessionPolicyChanged(session.id)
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
  startupAutoResponse(session, () => {
    writeInputToSession(session, '\r')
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
      onWritable: (listener) => onSocketWritable(ws, listener),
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
      disposePtyWork(pty)
    },
  }

  const subscription = session.pty.onData(
    measuredOutput(session, (data: string) => {
      if (disposed) return
      sessionCliControl(session)?.output()
      sessionCliControl(session)?.parser.feed(data)

      // Capture Anthropic API retry errors from the output stream вЂ” they
      // surface in CLI's terminal output well before any JSONL entry, so
      // intercepting here gives near-realtime error counts. We strip ANSI
      // and run the regex only when the chunk actually mentions
      // "anthropic" вЂ” typical chat streams skip the work entirely.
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
          recordError(
            m[1] ?? 'Unknown',
            m[2] ?? '',
            Number(m[3] ?? 0),
            Number(m[4] ?? 0),
            Number(m[5] ?? 0),
            m[0] ?? '',
          )
        }
        // Fatal (non-retryable) errors вЂ” single occurrence, no retry counter.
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
        // Localized status scan. The CLI status line ("* ShenaniganingвЂ¦ (58s В· в†“
        // 219 tokens)") lives in the terminal body (not the OSC title) and carries
        // a spinner glyph. Instead of ANSI-stripping the whole ~5KB chunk on every
        // frame, find spinner glyphs in the RAW chunk (a cheap char scan) and
        // strip+match only a small window around each вЂ” from the LAST (footer)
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

        // OSC title вЂ” only run the regex when the chunk actually contains an
        // OSC introducer byte. Skips the whole branch on plain text streams.
        if (data.indexOf('\x1b]') !== -1) {
          oscMatch = data.match(OSC_TITLE_RE)
        }
      }
      if (oscMatch) {
        const rawOscTitle = (oscMatch[1] ?? '').trim()

        // A plain startup title signals neither work nor a completed turn.
        const isWorking = !!rawOscTitle && !rawOscTitle.startsWith('вњі') && !rawOscTitle.startsWith('вЂє')
        // Prefer the live CLI status line ("ShenaniganingвЂ¦ (58s В· в†“ 219 tokens)")
        // when present вЂ” it's what the user sees in-terminal. Fall back to OSC title.
        const reportedTitle = isWorking ? (statusText ?? session.lastStatusText ?? rawOscTitle) : rawOscTitle
        if (rawOscTitle !== 'Claude Code' && !sessionCliControl(session)?.authoritative())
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
      // is tracked incrementally вЂ” the old code re-summed the whole в‰¤5000-line
      // buffer on EVERY chunk, and the CLI TUI repaints many chunks/sec, so at N
      // sessions that alone burned a core (25Г— worse since the 200в†’5000 bump).
      const lines = data.split('\n')
      // Push line-by-line вЂ” NEVER `push(...lines)`: spreading a big chunk's lines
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
      // Evict oldest only past cap+slack в†’ the O(n) splice runs once per ~slack of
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

      // Detached output is recovered through the bounded ring and explicit resize.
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
    }),
  )
}
