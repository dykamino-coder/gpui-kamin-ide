// The console side of a session's input: raw keys, the terminal's size and the
// answers to the CLI's startup prompts.
import { eventBus } from '../events/bus'
import type { PtySession } from '../types/pty'
import { acceptsInput } from './prompt-wait'
import { sessionCliControl } from './session-cli-control'
import {
  getSessionInputSnapshot,
  rawInputRefusal,
  setSessionPromptReady,
  writeCoordinatedInput,
} from './session-input-coordinator'
import { sendToClient } from './session-io'
import { sessionPolicyChanged } from './session-use'
import { startupAutoResponse } from './startup-auto-response'
import { cancelTerminalTasks } from './terminal-queue'
// Throttle session:updated emits for PTY input (max 1 per 2 sec per session)
const lastInputEmit = new Map<string, number>()
const INPUT_EMIT_INTERVAL = 2000

/** Drop a session's input-throttle bookkeeping. Called from cleanupSession so
 *  this module Map doesn't grow unbounded over the whole process lifetime
 *  (one stale entry per session ever created). */
export function clearInputThrottle(sessionId: string): void {
  lastInputEmit.delete(sessionId)
}

/**
 * Write PTY stdin data.
 */
export function writeInputToSession(session: PtySession, data: string): boolean {
  // Отдаёт, ЛЕГЛА ли запись. Молчаливый возврат на неживом PTY приводил к
  // тому, что смена модели рапортовалась успешной, даже когда команду никто
  // не получил (INC-2026-0053).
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
    cancelTerminalTasks(session)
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
