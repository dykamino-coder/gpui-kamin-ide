import type { PtySession } from './types'
import { recordSkillsMaintenance } from '../sync/skills-reload-telemetry'
import type { ReloadReason, SkillsReloadContext, SkillsReloadEvent } from '../sync/skills-reload-telemetry'

const INPUT_CLEAR_SETTLE_MS = 50
const INPUT_ECHO_QUIET_MS = 80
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
}

interface ActiveSubmission extends QueuedSubmission {
  clearTimer: ReturnType<typeof setTimeout> | null
  quietTimer: ReturnType<typeof setTimeout> | null
  hardTimer: ReturnType<typeof setTimeout> | null
  postEnterTimer: ReturnType<typeof setTimeout> | null
  outputSubscription: { dispose(): void } | null
  fired: boolean
}

interface PendingMaintenance {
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
  rawControlString: boolean
  lastRawInputAt: number
  queue: QueuedSubmission[]
  active: ActiveSubmission | null
  bufferedRawInput: string[]
  pendingMaintenance: Map<string, PendingMaintenance>
  maintenanceRevision: number
  maintenanceTimer: ReturnType<typeof setTimeout> | null
  /** Registered by the driver, started at the first prompt, then cleared. */
  preparation: Preparation | null
  /** Aborted by Ctrl+C or teardown while the preparation runs. */
  preparing: AbortController | null
}

/** A driver's work at the CLI's first prompt (prepareAtFirstPrompt). It resolves
 *  false when the CLI is not back at a prompt that takes a message: the held
 *  messages and keys are then dropped, never typed into an unknown screen. */
export type Preparation = (signal: AbortSignal) => Promise<boolean | void>

const sessionInputStates = new WeakMap<PtySession, SessionInputState>()

function inputState(session: PtySession): SessionInputState {
  let state = sessionInputStates.get(session)
  if (!state) {
    state = {
      promptReady: false,
      promptObserved: false,
      rawInputDirty: false,
      rawPasteMode: false,
      rawEscape: '',
      rawControlString: false,
      lastRawInputAt: 0,
      queue: [],
      active: null,
      bufferedRawInput: [],
      pendingMaintenance: new Map(),
      maintenanceRevision: 0,
      maintenanceTimer: null,
      preparation: null,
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

function canRunMaintenance(session: PtySession, state: SessionInputState): boolean {
  return (
    session.state === 'running' &&
    !session.detachedAt &&
    state.promptReady &&
    !state.rawInputDirty &&
    !state.active &&
    !state.preparation &&
    state.queue.length === 0 &&
    state.pendingMaintenance.size > 0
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
  const delay = Math.max(0, state.lastRawInputAt + MAINTENANCE_INPUT_QUIET_MS - Date.now())
  state.maintenanceTimer = setTimeout(() => {
    state.maintenanceTimer = null
    if (!canRunMaintenance(session, state)) return
    const first = state.pendingMaintenance.entries().next().value as [string, PendingMaintenance] | undefined
    if (!first) return
    const [maintenanceKey, pending] = first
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

function updateRawInputState(state: SessionInputState, data: string): void {
  for (const ch of data) {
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
        else if (sequence === '\x1b[A' || state.rawPasteMode) state.rawInputDirty = true
      } else if (state.rawEscape.startsWith('\x1bO') && state.rawEscape.length === 3) {
        if (ch === 'A' || state.rawPasteMode) state.rawInputDirty = true
        state.rawEscape = ''
      } else if (!state.rawEscape.startsWith('\x1b[') || state.rawEscape.length > 64) {
        if (ch >= ' ' && ch !== '\x7f') state.rawInputDirty = true
        state.rawEscape = ''
      }
      continue
    }
    if (ch === '\x1b') {
      state.rawEscape = ch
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
  state.lastRawInputAt = Date.now()
  updateRawInputState(state, data)
  schedulePendingMaintenance(session, state, 'raw-input-cleared')
}

function disposeActiveTimers(active: ActiveSubmission): void {
  if (active.clearTimer) clearTimeout(active.clearTimer)
  if (active.quietTimer) clearTimeout(active.quietTimer)
  if (active.hardTimer) clearTimeout(active.hardTimer)
  if (active.postEnterTimer) clearTimeout(active.postEnterTimer)
  try {
    active.outputSubscription?.dispose()
  } catch {
    /* noop */
  }
  active.clearTimer = null
  active.quietTimer = null
  active.hardTimer = null
  active.postEnterTimer = null
  active.outputSubscription = null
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

  if (submitted && active.kind === 'maintenance' && active.maintenanceKey) {
    const pending = state.pendingMaintenance.get(active.maintenanceKey)
    // Only acknowledge the revision that actually reached Enter. A newer sync
    // may have arrived while the previous reload was being rendered.
    if (pending?.revision === active.maintenanceRevision) {
      state.pendingMaintenance.delete(active.maintenanceKey)
    }
  }

  const buffered = state.bufferedRawInput.splice(0)
  for (const data of buffered) writeRawNow(session, state, data)

  const next = state.queue.shift()
  if (next && session.state === 'running') startSubmission(session, state, next)
  else schedulePendingMaintenance(session, state, 'queue-drained')
}

function startSubmission(session: PtySession, state: SessionInputState, queued: QueuedSubmission): void {
  if (session.state !== 'running') return
  cancelMaintenanceTimer(state)

  const active: ActiveSubmission = {
    ...queued,
    clearTimer: null,
    quietTimer: null,
    hardTimer: null,
    postEnterTimer: null,
    outputSubscription: null,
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
  try {
    session.pty.write('\x15')
  } catch {
    finishSubmission(session, state, active, false)
    return
  }

  active.clearTimer = setTimeout(() => {
    active.clearTimer = null
    if (state.active !== active || session.state !== 'running') {
      finishSubmission(session, state, active, false)
      return
    }

    const body = queued.text.replace(/\r\n?/g, '\n')
    const fireEnter = () => {
      if (active.fired || state.active !== active) return
      active.fired = true
      disposeActiveTimers(active)
      let submitted = false
      if (session.state === 'running') {
        try {
          session.pty.write('\r')
          state.promptReady = false
          submitted = true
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
    }

    active.outputSubscription = session.pty.onData(() => {
      if (active.fired || state.active !== active) return
      if (active.quietTimer) clearTimeout(active.quietTimer)
      active.quietTimer = setTimeout(fireEnter, INPUT_ECHO_QUIET_MS)
    })
    active.hardTimer = setTimeout(fireEnter, INPUT_HARD_MAX_MS)
    try {
      session.pty.write(`\x1b[200~${body}\x1b[201~`)
    } catch {
      finishSubmission(session, state, active, false)
    }
  }, INPUT_CLEAR_SETTLE_MS)
}

function cancelActiveSubmission(state: SessionInputState): void {
  state.preparing?.abort()
  state.preparing = null
  const active = state.active
  if (active) disposeActiveTimers(active)
  state.active = null
  state.queue = []
  state.bufferedRawInput = []
}

export function writeCoordinatedInput(session: PtySession, data: string): void {
  if (session.state !== 'running') return
  const state = inputState(session)
  if (data.includes('\x03')) {
    cancelActiveSubmission(state)
    writeRawNow(session, state, data)
  } else if (state.active) {
    state.bufferedRawInput.push(data)
  } else {
    writeRawNow(session, state, data)
  }
}

export function submitCoordinatedText(session: PtySession, text: string): void {
  if (session.state !== 'running') return
  const state = inputState(session)
  cancelMaintenanceTimer(state)
  const queued: QueuedSubmission = { kind: 'user', text }
  // A running PTY is not necessarily a CLI that can consume bracketed paste.
  // After its first prompt, retain native mid-turn queuing even while busy.
  if (!state.promptObserved || state.active || state.preparation) state.queue.push(queued)
  else startSubmission(session, state, queued)
}

/**
 * Work a CLI driver does at the CLI's first prompt before any message reaches
 * it, such as typing a command of the CLI and waiting for what it causes.
 * It holds the input like a submission does: messages queue, typed keys are
 * buffered, and both follow once `run` settles. Ctrl+C or teardown aborts its
 * signal; `run` checks it before each of its own writes to the PTY (they are not
 * user input) and stops. `run` resolving false drops what it held (Preparation).
 */
export function prepareAtFirstPrompt(session: PtySession, run: Preparation): void {
  const state = inputState(session)
  state.preparation = run
  if (state.promptReady && !state.active) startPreparation(session, state)
}

function startPreparation(session: PtySession, state: SessionInputState): void {
  const run = state.preparation
  state.preparation = null
  if (!run || session.state !== 'running') return
  cancelMaintenanceTimer(state)
  const active: ActiveSubmission = {
    kind: 'preparation',
    text: '',
    clearTimer: null,
    quietTimer: null,
    hardTimer: null,
    postEnterTimer: null,
    outputSubscription: null,
    fired: false,
  }
  state.active = active
  const preparing = new AbortController()
  state.preparing = preparing
  void run(preparing.signal)
    .then((deliver) => {
      if (deliver !== false || state.active !== active) return
      state.queue = []
      state.bufferedRawInput = []
    })
    .catch(() => {})
    .finally(() => {
      if (state.preparing === preparing) state.preparing = null
      finishSubmission(session, state, active, false)
    })
}

export function setSessionPromptReady(session: PtySession, promptReady: boolean): void {
  const state = inputState(session)
  state.promptReady = promptReady
  if (promptReady) {
    state.promptObserved = true
    if (!state.active && state.preparation) startPreparation(session, state)
    else if (!state.active) {
      const queued = state.queue.shift()
      if (queued) startSubmission(session, state, queued)
    }
    for (const ready of readyWaiters.get(session)?.splice(0) ?? []) ready()
  }
  schedulePendingMaintenance(session, state, 'prompt-ready')
}

const readyWaiters = new WeakMap<PtySession, Array<() => void>>()

/** Resolves once the CLI shows its prompt (SessionStart/Stop hook, CLI mod),
 *  or after `timeoutMs`. Input typed into a CLI that has not started yet can
 *  lose its bracketed-paste markers, and a multi-line message then arrives as
 *  one submission per line. */
export function whenPromptReady(session: PtySession, timeoutMs: number): Promise<void> {
  if (inputState(session).promptReady) return Promise.resolve()
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, timeoutMs)
    timer.unref?.()
    let waiters = readyWaiters.get(session)
    if (!waiters) readyWaiters.set(session, (waiters = []))
    waiters.push(() => {
      clearTimeout(timer)
      resolve()
    })
  })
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
): void {
  const state = inputState(session)
  state.maintenanceRevision++
  const queuedAt = Date.now()
  const coalesced = state.pendingMaintenance.has(key)
  // Only the fixed skills maintenance key participates in this diagnostic lane.
  const context = key === 'reload-skills' ? telemetry : undefined
  state.pendingMaintenance.set(key, { text, revision: state.maintenanceRevision, telemetry: context, queuedAt })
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
  const state = sessionInputStates.get(session)
  if (!state) return
  cancelMaintenanceTimer(state)
  state.preparing?.abort()
  state.preparation = null
  if (state.active) disposeActiveTimers(state.active)
  for (const pending of state.pendingMaintenance.values()) {
    recordSkillsMaintenance(pending.telemetry, session.id, 'cancelled', pending.revision, pending.queuedAt, {
      reason: 'teardown',
    })
  }
  sessionInputStates.delete(session)
}
