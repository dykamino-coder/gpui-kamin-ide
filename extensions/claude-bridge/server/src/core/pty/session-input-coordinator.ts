import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { deferUntilConfigured } from './session-configuration-gate'
import { sessionInputAllowed, clearSessionInputGuard } from './session-input-guard'
export { sessionInputAllowed, setSessionInputGuard } from './session-input-guard'
export type { SessionInputContext } from './session-input-guard'
import { nextPrompt, signalPrompt, closePrompt } from './prompt-wait'
import { waitForPaste } from './session-paste'
import { TERMINAL_COMMAND } from '../../shared/terminal-command'
import type { PtySession } from '../types/pty'
import type { InputSurface } from './terminal-input-screen'
import type { PrepareSubmission } from './cli-submissions'
import { recordSkillsMaintenance } from '../sync/skills-reload-telemetry'
import { inputBudget } from './session-input-budget'
import { clearConfiguredInput, holdConfiguredInput } from './session-configured-input'
import type { ReloadReason, SkillsReloadContext, SkillsReloadEvent } from '../sync/skills-reload-telemetry'

const INPUT_CLEAR_SETTLE_MS = 50
const INPUT_POST_ENTER_SETTLE_MS = 80
const INPUT_HARD_MAX_MS = 2000
const MAINTENANCE_INPUT_QUIET_MS = 300

interface QueuedSubmission {
  /** `preparation`: a driver's own work at the CLI's first prompt (prepareAtFirstPrompt). */
  kind: 'user' | 'maintenance' | 'preparation'
  text: string
  maintenanceKey?: string
  maintenanceRevision?: number
  telemetry?: SkillsReloadContext
  queuedAt?: number
  submitReason?: ReloadReason
  /** A user message's outcome: true once Enter reached the CLI, false when it
   *  was dropped before that (Ctrl+C, a failed preparation, teardown). */
  written?: (sent: boolean, boundary?: InputSurface) => void
  prepare?: PrepareSubmission
  /** A driver's native immediate-submit key; normal messages use Enter. */
  submitKey?: string
  /** Recheck the driver's screen immediately before each owned PTY write. */
  guard?: () => boolean
}

/** Empties the typed keys held during a submission and frees their budget. */
function takeBufferedRaw(state: SessionInputState): string[] {
  for (const release of state.bufferedRawRelease.splice(0)) release()
  return state.bufferedRawInput.splice(0)
}

/** Drops queued messages, telling each sender it was not sent. */
function dropQueue(state: SessionInputState): void {
  for (const queued of state.queue.splice(0)) queued.written?.(false)
}

interface ActiveSubmission extends QueuedSubmission {
  onPrepared?: () => void
  /** Only this transaction may finish the composer it has already pasted into. */
  ownsComposer: boolean
  clearTimer: ReturnType<typeof setTimeout> | null
  cancelPaste?: () => void
  postEnterTimer: ReturnType<typeof setTimeout> | null
  fired: boolean
}

interface PendingMaintenance {
  dispose?: () => void
  submitted?: () => void
  beforeSubmit?: () => boolean | void
  text: string
  revision: number
  telemetry?: SkillsReloadContext
  queuedAt: number
}

interface SessionInputState {
  promptReady: boolean
  promptObserved: boolean
  rawInputDirty: boolean
  rawPasteMode: boolean
  rawEscape: string
  rawEscapeNavigating: boolean
  rawControlString: boolean
  lastRawInputAt: number
  queue: QueuedSubmission[]
  active: ActiveSubmission | null
  bufferedRawInput: string[]
  /** Frees the input budget the buffered keys reserved (takeBufferedRaw). */
  bufferedRawRelease: Array<() => void>
  pendingMaintenance: Map<string, PendingMaintenance>
  maintenanceRevision: number
  maintenanceTimer: ReturnType<typeof setTimeout> | null
  disposals: Array<() => void>
  disposalTimer: ReturnType<typeof setTimeout> | null
  maintenanceRetryAt: number
  /** Registered by the driver, started at the first prompt, then cleared. */
  preparation: Preparation | null
  /** A preparation cancelled before it finished waits for the next message
   *  instead of the next prompt: Ctrl+C does not restart it at once. */
  preparationOnMessage: boolean
  /** The running preparation's signals (PreparationControl). */
  preparing: { ended: AbortController; cancelled: AbortController } | null
}

/** What a preparation is given while it runs (prepareAtFirstPrompt). */
export interface PreparationControl {
  /** Teardown: the session is over, nothing more is written to the PTY. */
  ended: AbortSignal
  /** Ctrl+C: stop waiting and put the CLI's screen back at its prompt; the
   *  input stays held until the preparation settles. */
  cancelled: AbortSignal
  /** Texts of the messages held now, oldest first. */
  held(): string[]
}

/** How a preparation settled. `done`: the held messages and keys follow.
 *  `again`: the work did not finish (Ctrl+C); the held messages follow only
 *  after it runs once more, and it waits for the next message if none is held.
 *  `drop`: the CLI is not back at a prompt that takes a message; what it held
 *  is dropped, never typed into an unknown screen. */
export type PreparationOutcome = 'done' | 'again' | 'drop'

/** A driver's work at the CLI's first prompt (prepareAtFirstPrompt). */
export type Preparation = (control: PreparationControl) => Promise<PreparationOutcome>

const sessionInputStates = new WeakMap<PtySession, SessionInputState>()
const inputSurfaces = new WeakMap<PtySession, InputSurface>()

/** A native panel owns both physical input and semantic/mod submissions. */
export function sessionInputPanelOpen(session: PtySession): boolean {
  return inputSurfaces.get(session)?.kind === 'panel'
}

/** The rendered owner can withhold an idle hook. Only a freshly returned,
 * empty editor can discard edit bookkeeping left by a native dialog. */
export function reconcileSessionInputSurface(session: PtySession, surface: InputSurface): void {
  const previous = inputSurfaces.get(session)
  inputSurfaces.set(session, surface)
  const state = inputState(session)
  if (surface.returned > (previous?.returned ?? 0) && surface.draft === '' && !state.active) {
    state.rawInputDirty = false
    state.rawPasteMode = false
    state.rawEscape = ''
    state.rawEscapeNavigating = false
  }
  if (surface.kind === 'panel' || surface.kind === 'busy') setSessionPromptReady(session, false)
  settleShownDraft(session, state)
}

/** A key reaches the CLI's screen a moment after it was written: a frame
 *  painted in between still shows the composer before that key. Only frames
 *  painted after the key count, and the empty one must still be the latest
 *  this long after the key. */
const DRAFT_ECHO_SETTLE_MS = 150

function showsEmptyComposer(surface: InputSurface | undefined): boolean {
  return (surface?.kind === 'composer' || surface?.kind === 'busy') && surface.complete === true && surface.draft === ''
}

/** The console has a draft when the CLI's composer shows one. Key bookkeeping
 *  can only guess (a digit may answer a dialog, a backspace may erase the
 *  whole text); a freshly painted, empty composer is the fact that settles it.
 *  A frame painted right after a key may predate its echo, so the empty
 *  composer must still be on screen once the echo had time to arrive. */
function settleShownDraft(session: PtySession, state: SessionInputState): void {
  if (!state.rawInputDirty || state.active || state.rawPasteMode) return
  if (!showsEmptyComposer(inputSurfaces.get(session))) return
  const keysAt = state.lastRawInputAt
  const wait = keysAt + DRAFT_ECHO_SETTLE_MS - Date.now()
  const settle = () => {
    if (state.lastRawInputAt !== keysAt || state.active || state.rawPasteMode) return
    if (!showsEmptyComposer(inputSurfaces.get(session))) return
    if (!state.rawInputDirty) return
    state.rawInputDirty = false
    state.rawEscape = ''
    state.rawEscapeNavigating = false
    schedulePendingMaintenance(session, state, 'raw-input-cleared')
  }
  if (wait <= 0) settle()
  else setTimeout(settle, wait).unref?.()
}

function inputState(session: PtySession): SessionInputState {
  let state = sessionInputStates.get(session)
  if (!state) {
    state = {
      promptReady: false,
      promptObserved: false,
      rawInputDirty: false,
      rawPasteMode: false,
      rawEscape: '',
      rawEscapeNavigating: false,
      rawControlString: false,
      lastRawInputAt: 0,
      queue: [],
      active: null,
      bufferedRawInput: [],
      bufferedRawRelease: [],
      pendingMaintenance: new Map(),
      maintenanceRevision: 0,
      maintenanceTimer: null,
      disposals: [],
      disposalTimer: null,
      maintenanceRetryAt: 0,
      preparation: null,
      preparationOnMessage: false,
      preparing: null,
    }
    sessionInputStates.set(session, state)
  }
  return state
}

function cancelMaintenanceTimer(state: SessionInputState): void {
  if (!state.maintenanceTimer) return
  clearTimeout(state.maintenanceTimer)
  state.maintenanceTimer = null
}

/** Cleanup owns its resource until it succeeds, including after replacement/exit. */
function retireMaintenance(session: PtySession, state: SessionInputState, pending: PendingMaintenance): void {
  if (!pending.dispose) return
  state.disposals.push(pending.dispose)
  drainDisposals(session, state)
}

function drainDisposals(session: PtySession, state: SessionInputState): void {
  if (state.disposalTimer) return
  while (state.disposals.length) {
    try {
      state.disposals[0]!()
      state.disposals.shift()
    } catch {
      state.disposalTimer = setTimeout(() => {
        state.disposalTimer = null
        drainDisposals(session, state)
        schedulePendingMaintenance(session, state)
      }, 1000)
      state.disposalTimer.unref?.()
      return
    }
  }
}

function canRunMaintenance(session: PtySession, state: SessionInputState): boolean {
  return (
    session.state === 'running' &&
    !session.detachedAt &&
    state.promptReady &&
    !state.rawInputDirty &&
    !state.active &&
    !state.preparation &&
    state.queue.length === 0 &&
    state.pendingMaintenance.size > 0 &&
    state.disposals.length === 0
  )
}

function schedulePendingMaintenance(
  session: PtySession,
  state = inputState(session),
  reason: ReloadReason = 'sync-ready',
): void {
  if (!canRunMaintenance(session, state)) {
    cancelMaintenanceTimer(state)
    return
  }
  if (state.maintenanceTimer) return

  // Older clients send raw Ctrl+U immediately before session:submitText. Keep
  // this short reservation window so maintenance cannot take that prompt.
  const delay = Math.max(
    0,
    state.lastRawInputAt + MAINTENANCE_INPUT_QUIET_MS - Date.now(),
    state.maintenanceRetryAt - Date.now(),
  )
  state.maintenanceTimer = setTimeout(() => {
    state.maintenanceTimer = null
    if (!canRunMaintenance(session, state)) return
    const first = state.pendingMaintenance.entries().next().value as [string, PendingMaintenance] | undefined
    if (!first) return
    const [maintenanceKey, pending] = first
    let ready: boolean
    try {
      ready = pending.beforeSubmit?.() !== false
    } catch {
      state.maintenanceRetryAt = Date.now() + 1000
      schedulePendingMaintenance(session, state, reason)
      return
    }
    if (!ready) {
      state.pendingMaintenance.delete(maintenanceKey)
      retireMaintenance(session, state, pending)
      schedulePendingMaintenance(session, state, reason)
      return
    }
    state.maintenanceRetryAt = 0
    startSubmission(session, state, {
      kind: 'maintenance',
      text: pending.text,
      maintenanceKey,
      maintenanceRevision: pending.revision,
      telemetry: pending.telemetry,
      queuedAt: pending.queuedAt,
      submitReason: reason,
    })
  }, delay)
}

/** Replies and focus reports contain no composer edits. Incomplete frames stay conservative. */
export function isTerminalResponseInput(data: string): boolean {
  return data.length > 0 && /^(?:\x1b\[(?:[IO]|[?>]?[\d;]*c|[\d;]+R)|\x1b\]7501;\?(?:\x07|\x1b\\))+$/.test(data)
}

function updateRawInputState(state: SessionInputState, data: string, navigating = false): void {
  if (Date.now() - state.lastRawInputAt > 1000) {
    state.rawEscape = ''
    state.rawControlString = false
  }
  for (const ch of data) {
    // Edit controls always belong to the composer, even after an incomplete escape.
    if (ch === '\x15' || ch === '\x03') {
      state.rawEscape = ''
      state.rawControlString = false
      state.rawPasteMode = false
      state.rawInputDirty = false
      continue
    }
    if (state.rawEscape && !state.rawControlString) {
      const continues = state.rawEscape === '\x1b' ? '[O]'.includes(ch) : ch >= ' ' && ch <= '~'
      if (!continues || state.rawEscape.length > 64) state.rawEscape = ''
    }
    if (state.rawControlString) {
      if (ch === '\x07' || (state.rawEscape === '\x1b' && ch === '\\')) {
        state.rawControlString = false
        state.rawEscape = ''
      } else state.rawEscape = ch === '\x1b' ? ch : ''
      continue
    }
    if (state.rawEscape) {
      state.rawEscape += ch
      if (state.rawEscape === '\x1b]') {
        state.rawControlString = true
        state.rawEscape = ''
      } else if (state.rawEscape === '\x1b[' || state.rawEscape === '\x1bO') {
        continue
      } else if (state.rawEscape.startsWith('\x1b[') && ch >= '@' && ch <= '~') {
        const sequence = state.rawEscape
        state.rawEscape = ''
        if (sequence === '\x1b[200~') state.rawPasteMode = true
        else if (sequence === '\x1b[201~') state.rawPasteMode = false
        // Up/history can restore text whose length the server cannot observe.
        else if ((sequence === '\x1b[A' && !state.rawEscapeNavigating && !navigating) || state.rawPasteMode)
          state.rawInputDirty = true
      } else if (state.rawEscape.startsWith('\x1bO') && state.rawEscape.length === 3) {
        if ((ch === 'A' && !state.rawEscapeNavigating && !navigating) || state.rawPasteMode) state.rawInputDirty = true
        state.rawEscape = ''
      } else if (!state.rawEscape.startsWith('\x1b[') || state.rawEscape.length > 64) {
        if (ch >= ' ' && ch !== '\x7f') state.rawInputDirty = true
        state.rawEscape = ''
      }
      continue
    }
    if (ch === '\x1b') {
      state.rawEscape = ch
      state.rawEscapeNavigating = navigating
      continue
    }
    if (state.rawPasteMode) {
      state.rawInputDirty = true
      continue
    }
    if (ch === '\x15' || ch === '\x03') {
      state.rawInputDirty = false
      continue
    }
    if (ch === '\r' || ch === '\n') {
      state.rawInputDirty = false
      state.promptReady = false
      continue
    }
    // Backspace stays conservative because the server cannot count graphemes.
    if (ch >= ' ' && ch !== '\x7f') state.rawInputDirty = true
  }
}

function writeRawNow(session: PtySession, state: SessionInputState, data: string): void {
  if (session.state !== 'running') return
  cancelMaintenanceTimer(state)
  session.pty.write(data)
  // Up recalls history into the prompt only when the prompt has the keys.
  // Keys that answer an open panel edit no draft; the one beneath it stays.
  const draftBefore = state.rawInputDirty
  updateRawInputState(state, data, session.arrowsNavigate?.())
  if (sessionInputPanelOpen(session)) state.rawInputDirty = draftBefore
  state.lastRawInputAt = Date.now()
  // A console that keeps no typed text (ChatGPT's thread log) has no draft.
  if ((session.pty as { holdsTypedInput?: boolean }).holdsTypedInput === false) state.rawInputDirty = false
  schedulePendingMaintenance(session, state, 'raw-input-cleared')
}

function disposeActiveTimers(active: ActiveSubmission): void {
  if (active.clearTimer) clearTimeout(active.clearTimer)
  if (active.postEnterTimer) clearTimeout(active.postEnterTimer)
  try {
    active.cancelPaste?.()
  } catch {
    /* noop */
  }
  active.clearTimer = null
  active.postEnterTimer = null
  active.cancelPaste = undefined
}

function finishSubmission(
  session: PtySession,
  state: SessionInputState,
  active: ActiveSubmission,
  submitted: boolean,
): void {
  if (state.active !== active) return
  disposeActiveTimers(active)
  state.active = null
  if (!submitted && active.kind === 'maintenance') state.maintenanceRetryAt = Date.now() + 1000
  active.written?.(submitted)

  const buffered = takeBufferedRaw(state)
  for (const data of buffered) writeCoordinatedInput(session, data)

  const next = state.queue.shift()
  if (next && session.state === 'running') startSubmission(session, state, next)
  else schedulePendingMaintenance(session, state, 'queue-drained')
}

/** A redraw can temporarily revoke readiness after clear/paste. Keep ownership
 * of this transaction while it settles instead of pasting the same send again.
 * Persistent blocks still refuse the write, and cancellation clears the timer. */
function whenInputAllowed(
  session: PtySession,
  state: SessionInputState,
  active: ActiveSubmission,
  write: () => void,
): void {
  const deadline = Date.now() + INPUT_HARD_MAX_MS
  const check = () => {
    active.clearTimer = null
    if (state.active !== active) return
    if (session.state !== 'running') {
      finishSubmission(session, state, active, false)
    } else if (sessionInputAllowed(session, active) && active.guard?.() !== false) {
      write()
    } else if (Date.now() >= deadline) {
      finishSubmission(session, state, active, false)
    } else {
      active.clearTimer = setTimeout(check, INPUT_CLEAR_SETTLE_MS)
    }
  }
  check()
}

function startSubmission(session: PtySession, state: SessionInputState, queued: QueuedSubmission): void {
  if (session.state !== 'running') return
  if (
    sessionInputPanelOpen(session) ||
    deferUntilConfigured(session, state, () => setSessionPromptReady(session, state.promptReady))
  ) {
    state.queue.unshift(queued)
    return
  }
  cancelMaintenanceTimer(state)
  if (queued.prepare) {
    const prepared = queued.prepare()
    if (Buffer.byteLength(prepared.text) > 131_072) {
      queued.written?.(false)
      const next = state.queue.shift()
      if (next) startSubmission(session, state, next)
      else schedulePendingMaintenance(session, state, 'queue-drained')
      return
    }
    queued.text = prepared.text
    const written = queued.written
    queued.written = (sent, boundary) => {
      if (sent) prepared.accepted()
      if (boundary) written?.(sent, boundary)
      else written?.(sent)
    }
    queued.prepare = undefined
  }

  // Clearing or pasting can already paint native command completion. Capture
  // ownership before any transaction write, not after our own UI appears.
  const surface = inputSurfaces.get(session)
  const boundary = surface && { ...surface }
  // A slash command can open its own completion. Ordinary AGY messages must
  // never answer a picker that took focus after admission.
  const observe =
    capabilitiesOf(session.engine)?.guardPickerFocus && surface && !TERMINAL_COMMAND.test(queued.text)
      ? () => inputSurfaces.get(session)
      : undefined
  const active: ActiveSubmission = {
    ...queued,
    guard: observe ? () => observe()?.panel === boundary?.panel && queued.guard?.() !== false : queued.guard,
    ownsComposer: false,
    clearTimer: null,
    postEnterTimer: null,
    fired: false,
  }
  state.active = active
  state.rawInputDirty = false
  if (active.kind === 'maintenance') {
    recordSkillsMaintenance(active.telemetry, session.id, 'started', active.maintenanceRevision!, active.queuedAt!, {
      reason: active.submitReason,
    })
  }

  // Clear, paste and Enter are coordinator-owned. No raw or programmatic input
  // can interleave while this transaction is active.
  if (!sessionInputAllowed(session) || active.guard?.() === false) {
    finishSubmission(session, state, active, false)
    return
  }
  // Admission grants the whole clear/paste/Enter transaction. Ctrl+U itself
  // can redraw an incomplete composer; it must not revoke our own admission.
  active.ownsComposer = true
  try {
    session.pty.write('\x15')
  } catch {
    finishSubmission(session, state, active, false)
    return
  }

  active.clearTimer = setTimeout(() => {
    active.clearTimer = null
    whenInputAllowed(session, state, active, () => {
      const body = queued.text.replace(/\r\n?/g, '\n')
      const fireEnter = (ready: boolean) => {
        if (active.fired || state.active !== active) return
        if (!ready) return finishSubmission(session, state, active, false)
        disposeActiveTimers(active)
        whenInputAllowed(session, state, active, () => {
          let submitted = false
          if (session.state === 'running' && sessionInputAllowed(session, active) && active.guard?.() !== false) {
            try {
              session.pty.write(active.submitKey ?? '\r')
              active.fired = true
              state.promptReady = false
              submitted = true
              const written = active.written
              active.written = undefined
              if (boundary) written?.(true, boundary)
              else written?.(true)
              if (active.kind === 'maintenance' && active.maintenanceKey) {
                const pending = state.pendingMaintenance.get(active.maintenanceKey)
                // Enter, rather than a timer or cancellation, commits this revision.
                if (pending && pending.revision === active.maintenanceRevision) {
                  state.pendingMaintenance.delete(active.maintenanceKey)
                  pending.submitted?.()
                  retireMaintenance(session, state, pending)
                }
              }
              if (active.kind === 'maintenance') {
                recordSkillsMaintenance(
                  active.telemetry,
                  session.id,
                  'enter-written',
                  active.maintenanceRevision!,
                  active.queuedAt!,
                  { reason: active.submitReason },
                )
              }
            } catch {
              /* PTY exited between state check and write */
            }
          }
          if (!submitted) finishSubmission(session, state, active, false)
          else {
            // Starting another Ctrl+U in the same tick can clear the command before
            // Ink consumes Enter, so retain the transaction for one short settle.
            active.postEnterTimer = setTimeout(
              () => finishSubmission(session, state, active, true),
              INPUT_POST_ENTER_SETTLE_MS,
            )
          }
        })
      }

      try {
        active.cancelPaste = waitForPaste(session, observe, body, INPUT_HARD_MAX_MS, fireEnter)
        // The driver's authoritative dialog guard still runs before Enter.
        // Ownership never carries over to another send.
        session.pty.write(`\x1b[200~${body}\x1b[201~`)
      } catch {
        finishSubmission(session, state, active, false)
      }
    })
  }, INPUT_CLEAR_SETTLE_MS)
}

/** Ctrl+C drops what is held. It returns true when a preparation owns the CLI's
 *  screen: the preparation is cancelled and keeps the input held until it has
 *  put the screen back at the prompt, and the key does not reach the CLI (it
 *  would land in the driver's own screen, and no turn of the user runs yet). */
function cancelActiveSubmission(state: SessionInputState): boolean {
  takeBufferedRaw(state)
  dropQueue(state)
  if (state.active?.kind === 'preparation' && state.preparing) {
    state.preparing.cancelled.abort()
    return true
  }
  const active = state.active
  if (active) {
    disposeActiveTimers(active)
    // Enter may have reached the CLI just before the Ctrl+C.
    active.written?.(active.fired)
  }
  state.active = null
  return false
}

/** Typed keys are held (and take budget) behind a submission being typed or a
 *  cancelled preparation that runs before the user's next input. */
function holdsTypedInput(state: SessionInputState): boolean {
  return Boolean(state.active || (state.preparation && state.preparationOnMessage))
}

/** The reason typed input would be refused now, before anything sees it:
 *  only keys held behind a submission being typed take budget. */
export function rawInputRefusal(session: PtySession, data: string): string | undefined {
  const held = holdConfiguredInput(session, data, sessionInputPanelOpen(session))
  if (held) return held.refusal
  const state = sessionInputStates.get(session)
  if (!state || !holdsTypedInput(state) || data.includes('\x03')) return undefined
  const reserved = inputBudget(session).reserve(Buffer.byteLength(data))
  if (typeof reserved === 'string') return reserved
  reserved.release()
  return undefined
}

/** Returns the reason when typed input is refused: keys held while a message
 *  is being typed reserve their bytes in the session's input budget. */
export function writeCoordinatedInput(session: PtySession, data: string): string | undefined {
  if (session.state !== 'running') return undefined
  const held = holdConfiguredInput(session, data, sessionInputPanelOpen(session), (key) =>
    writeCoordinatedInput(session, key),
  )
  if (held) return held.refusal
  const state = inputState(session)
  if (data.includes('\x03')) {
    if (!cancelActiveSubmission(state)) writeRawNow(session, state, data)
  } else if (holdsTypedInput(state)) {
    // Keys typed while a cancelled preparation waits for the user's next input
    // are that input: they are held and the preparation runs before them, so a
    // message typed into the console reaches the CLI with the driver's work done.
    const reserved = inputBudget(session).reserve(Buffer.byteLength(data))
    if (typeof reserved === 'string') return reserved
    state.bufferedRawInput.push(data)
    state.bufferedRawRelease.push(reserved.release)
    if (!state.active && state.promptReady) startPreparation(session, state)
  } else {
    writeRawNow(session, state, data)
  }
  return undefined
}

export function submitCoordinatedText(
  session: PtySession,
  text: string,
  written?: (sent: boolean, boundary?: InputSurface) => void,
  prepare?: PrepareSubmission,
  guard?: () => boolean,
  submitKey?: string,
): void {
  if (session.state !== 'running') return written?.(false)
  const state = inputState(session)
  cancelMaintenanceTimer(state)
  const queued: QueuedSubmission = { kind: 'user', text, written, prepare, guard, submitKey }
  // A running PTY is not necessarily a CLI that can consume bracketed paste.
  // After its first prompt, retain native mid-turn queuing even while busy.
  if (
    !state.promptObserved ||
    state.active ||
    state.preparation ||
    deferUntilConfigured(session, state, () => setSessionPromptReady(session, state.promptReady))
  ) {
    state.queue.push(queued)
    // A preparation cancelled earlier runs again before this message.
    if (state.preparation && state.promptReady && !state.active) startPreparation(session, state)
  } else startSubmission(session, state, queued)
}

/**
 * Work a CLI driver does at the CLI's first prompt before any message reaches
 * it, such as typing a command of the CLI and waiting for what it causes.
 * It holds the input like a submission does: messages queue, typed keys are
 * buffered, and both follow once `run` settles (PreparationOutcome). Teardown
 * aborts `ended`: `run` checks it before each of its own writes to the PTY (they
 * are not user input) and stops. Ctrl+C aborts `cancelled` and drops what was
 * held; `run` then restores the CLI's prompt before it settles.
 */
export function prepareAtFirstPrompt(session: PtySession, run: Preparation): void {
  const state = inputState(session)
  state.preparation = run
  state.preparationOnMessage = false
  if (state.promptReady && !state.active) startPreparation(session, state)
}

/** One notification for the current startup command. A newer request replaces
 * the old listener and teardown discards it with the active submission. */
export function notifyAfterPreparation(session: PtySession, ready: () => void): void {
  const active = inputState(session).active
  if (active?.kind === 'preparation') active.onPrepared = ready
}

function startPreparation(session: PtySession, state: SessionInputState): void {
  const run = state.preparation
  if (!run || session.state !== 'running') return
  if (
    state.preparationOnMessage &&
    !state.queue.some((queued) => queued.kind === 'user') &&
    state.bufferedRawInput.length === 0
  )
    return
  state.preparation = null
  state.preparationOnMessage = false
  cancelMaintenanceTimer(state)
  const active: ActiveSubmission = {
    kind: 'preparation',
    ownsComposer: false,
    text: '',
    clearTimer: null,
    postEnterTimer: null,
    fired: false,
  }
  state.active = active
  const preparing = { ended: new AbortController(), cancelled: new AbortController() }
  state.preparing = preparing
  const control: PreparationControl = {
    ended: preparing.ended.signal,
    cancelled: preparing.cancelled.signal,
    held: () => state.queue.filter((queued) => queued.kind === 'user').map((queued) => queued.text),
  }
  void run(control)
    .catch((): PreparationOutcome => 'drop')
    .then((outcome) => {
      if (state.preparing === preparing) state.preparing = null
      if (state.active !== active) return
      if (outcome === 'drop') {
        dropQueue(state)
        takeBufferedRaw(state)
      } else if (outcome === 'again') {
        // The messages and typed keys wait for the preparation: it starts again
        // at once when either is held, else at the user's next input.
        state.preparation = run
        state.preparationOnMessage = true
        disposeActiveTimers(active)
        state.active = null
        if (state.promptReady) startPreparation(session, state)
        return
      }
      // A returned prompt may still be settling according to the driver's
      // guard. Keep the held input until both contracts agree, rather than
      // immediately rejecting the first message or flushing keys into a panel.
      const deadline = Date.now() + INPUT_HARD_MAX_MS
      const release = () => {
        if (state.active !== active) return
        if (outcome === 'done' && session.state === 'running' && !sessionInputAllowed(session)) {
          if (Date.now() < deadline) {
            active.clearTimer = setTimeout(release, INPUT_CLEAR_SETTLE_MS)
            return
          }
          dropQueue(state)
          takeBufferedRaw(state)
        }
        finishSubmission(session, state, active, false)
        if (
          outcome === 'done' &&
          !control.cancelled.aborted &&
          session.state === 'running' &&
          sessionInputAllowed(session)
        )
          active.onPrepared?.()
      }
      release()
    })
}

export function setSessionPromptReady(session: PtySession, promptReady: boolean): void {
  const state = inputState(session)
  const owner = inputSurfaces.get(session)?.kind
  if (owner === 'panel' || owner === 'busy') promptReady = false
  state.promptReady = promptReady
  if (promptReady) {
    state.promptObserved = true
    if (!state.active && state.preparation) startPreparation(session, state)
    else if (!state.active && !state.preparation) {
      const queued = state.queue.shift()
      if (queued) startSubmission(session, state, queued)
    }
    signalPrompt(session)
  }
  schedulePendingMaintenance(session, state, 'prompt-ready')
}

/** Resolves once the CLI shows its prompt (SessionStart/Stop hook, CLI mod),
 *  or after `timeoutMs`. Input typed into a CLI that has not started yet can
 *  lose its bracketed-paste markers, and a multi-line message then arrives as
 *  one submission per line. */
export function whenPromptReady(session: PtySession, timeoutMs: number): Promise<void> {
  if (inputState(session).promptReady) return Promise.resolve()
  return nextPrompt(session, timeoutMs)
}

export function notifySessionAttachmentChanged(session: PtySession): void {
  schedulePendingMaintenance(session, inputState(session), 'reattach')
}

export function requestMaintenanceSubmission(
  session: PtySession,
  key: string,
  text: string,
  telemetry?: SkillsReloadContext,
  overlayRefreshed?: boolean,
  beforeSubmit?: () => boolean | void,
  dispose?: () => void,
  submitted?: () => void,
): void {
  const state = inputState(session)
  state.maintenanceRevision++
  const queuedAt = Date.now()
  const coalesced = state.pendingMaintenance.has(key)
  const previous = state.pendingMaintenance.get(key)
  // Only the fixed skills maintenance key participates in this diagnostic lane.
  const context = key === 'reload-skills' ? telemetry : undefined
  state.pendingMaintenance.set(key, {
    text,
    revision: state.maintenanceRevision,
    telemetry: context,
    queuedAt,
    beforeSubmit,
    dispose,
    submitted,
  })
  if (previous) retireMaintenance(session, state, previous)
  const blockedBy: SkillsReloadEvent['blockedBy'] =
    session.state !== 'running'
      ? 'not-running'
      : session.detachedAt
        ? 'detached'
        : !state.promptReady
          ? 'prompt-not-ready'
          : state.rawInputDirty
            ? 'raw-input'
            : state.active
              ? 'submission-active'
              : state.queue.length
                ? 'user-queue'
                : state.lastRawInputAt + MAINTENANCE_INPUT_QUIET_MS > queuedAt
                  ? 'input-quiet'
                  : 'ready'
  recordSkillsMaintenance(context, session.id, 'queued', state.maintenanceRevision, queuedAt, {
    blockedBy,
    coalesced,
    overlayRefreshed,
  })
  schedulePendingMaintenance(session, state)
}

export function getSessionInputSnapshot(session: PtySession): {
  promptReady: boolean
  promptObserved: boolean
  rawInputDirty: boolean
  activeKind: QueuedSubmission['kind'] | null
  queuedSubmissions: number
  pendingMaintenance: string[]
} {
  const state = inputState(session)
  return {
    promptReady: state.promptReady,
    promptObserved: state.promptObserved,
    rawInputDirty: state.rawInputDirty,
    activeKind: state.active?.kind ?? null,
    queuedSubmissions: state.queue.length,
    pendingMaintenance: [...state.pendingMaintenance.keys()],
  }
}

export function clearSessionInputState(session: PtySession): void {
  clearConfiguredInput(session)
  closePrompt(session)
  inputSurfaces.delete(session)
  clearSessionInputGuard(session)
  const state = sessionInputStates.get(session)
  if (!state) return
  cancelMaintenanceTimer(state)
  state.preparing?.ended.abort()
  state.preparation = null
  const active = state.active
  state.active = null
  const queued = state.queue.splice(0)
  takeBufferedRaw(state)
  if (active) disposeActiveTimers(active)
  for (const pending of state.pendingMaintenance.values()) {
    retireMaintenance(session, state, pending)
    recordSkillsMaintenance(pending.telemetry, session.id, 'cancelled', pending.revision, pending.queuedAt, {
      reason: 'teardown',
    })
  }
  state.pendingMaintenance.clear()
  sessionInputStates.delete(session)
  active?.written?.(false)
  for (const item of queued) item.written?.(false)
}
