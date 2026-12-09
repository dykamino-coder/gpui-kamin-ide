// A delivery belongs to the session instance, never to a socket or a grace timer.
import type { PtySession } from '../pty/types'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { listSession, removeSessionHooks } from './registry'
import { cancelSessionLocalExecs, dispatchHook } from './dispatcher'
import { flushHookNotices, queueSessionEndItem } from './hook-notices'
import type { HookExecutionResult, RegisteredHook } from './types'
import { matcherAccepts } from './tool-names'
import { capabilitiesOf } from '../../shared/engine-capabilities'

export type SessionEndOutcome = 'success' | 'error' | 'unacknowledged'
interface Closing {
  done: Promise<SessionEndOutcome>
  resolve: (outcome: SessionEndOutcome) => void
  native: Map<string, Promise<HookExecutionResult>>
  outcome: SessionEndOutcome
  hooks: RegisteredHook[]
  reason?: string
  bridge?: Promise<void>
  settled?: boolean
  matched?: boolean
  /** Bridge's own SessionEnd observer was called: the CLI did fire SessionEnd. */
  fired?: boolean
  /** Hooks whose outcome is recorded: one answer per hook and instance. */
  answered: Set<string>
}
const closings = new WeakMap<PtySession, Closing>()
/** The declarations this instance registered, taken before a replacement
 * under the same session ID registers (or clears) its own. */
const owned = new WeakMap<PtySession, RegisteredHook[]>()
// One budget for the old instance, not ten minutes per user command.
export const SESSION_END_TIMEOUT_MS = 60_000

/** Bridge-internal declarations (status observers) are never the user's:
 * their outcome goes to the server log, never into the chat. */
function internal(hook: RegisteredHook): boolean {
  return hook.source.kind === 'bridge'
}

/** Which engine registered a declaration (codex-tool-hooks.ts,
 * antigravity-hooks.ts, proxy-rewriter.ts). One session ID hosts the
 * registrations of every engine the chat moved through. */
function registeredBy(session: PtySession, hook: RegisteredHook): boolean {
  const mark = hook.antigravityHook ? 'antigravityHook' : hook.codexToolHook ? 'codexToolHook' : null
  return mark === (capabilitiesOf(session.engine)?.hookMark ?? null)
}

function ownHooks(session: PtySession): RegisteredHook[] {
  return owned.get(session) ?? listSession(session.id).filter((hook) => registeredBy(session, hook))
}

/** Snapshot the hooks owned by this session instance before teardown clears them. */
export function snapshotSessionHooks(session: PtySession): RegisteredHook[] {
  return [...ownHooks(session)]
}

/** Taken when an engine switch begins, before the joining engine registers. */
export function rememberSessionHooks(session: PtySession): void {
  owned.set(session, ownHooks(session))
}

/** The switch was abandoned: the instance keeps running and owns the live
 * registry again (a settings refresh may re-register). */
export function keepSessionHooks(session: PtySession): void {
  owned.delete(session)
}

/** The settled instance's registrations leave the shared registry; the
 * joining engine's own stay. */
export function forgetSessionHooks(session: PtySession): void {
  const mine = new Set(ownHooks(session))
  removeSessionHooks(session.id, (hook) => mine.has(hook))
}

export function sessionClosing(session: PtySession, reason?: string): Closing {
  let closing = closings.get(session)
  if (!closing) {
    let resolve!: Closing['resolve']
    const done = new Promise<SessionEndOutcome>((finish) => {
      resolve = finish
    })
    closing = { done, resolve, native: new Map(), outcome: 'success', hooks: ownHooks(session), answered: new Set() }
    closings.set(session, closing)
  }
  closing.reason ??= reason
  return closing
}

/** Hibernation and in-conversation restarts stop the process, not the session.
 *  Decided by the stop reason (never by the generic `isRestarting` flag, which
 *  engine switches also set to suppress pty-exit noise while still running
 *  SessionEnd for the leaving engine). */
const CONTINUITY_REASONS = new Set(['hibernate', 'restart', 'model_restart', 'effort_restart'])
export function isProcessContinuityStop(session: PtySession, reason?: string): boolean {
  const effectiveReason = reason ?? closings.get(session)?.reason
  return Boolean(session.hibernating || (effectiveReason && CONTINUITY_REASONS.has(effectiveReason)))
}

/** These commands end a native conversation, but leave this CLI instance alive. */
function conversationOnly(session: PtySession, reason: unknown): boolean {
  return !session.teardown && !session.isRestarting && (reason === 'clear' || reason === 'resume')
}

/** Bridge's status observer for SessionEnd was called by the CLI. */
export function observeSessionEndFired(session: PtySession, reason?: unknown): void {
  if (isProcessContinuityStop(session) || conversationOnly(session, reason)) return
  sessionClosing(session).fired = true
}

function recordResult(session: PtySession, hookId: string, result: HookExecutionResult, called = true): void {
  const closing = sessionClosing(session)
  if (closing.settled || closing.answered.has(hookId)) return
  closing.answered.add(hookId)
  if (result.outcome === 'success' && result.exitCode === 0) return
  const hook = closing.hooks.find((item) => item.id === hookId)
  if (!hook || internal(hook)) {
    console.warn('Bridge SessionEnd observer did not settle', session.id, hookId, result.outcome, result.stderr)
    return
  }
  const unknown =
    result.receipt === 'unacknowledged' ||
    (result.receipt !== 'acknowledged' && (result.outcome === 'timeout' || result.outcome === 'cancelled'))
  // The CLI runs every SessionEnd matcher together: when Bridge's own observer
  // was not called either, the CLI ended without firing SessionEnd at all.
  const observable = closing.hooks.some((item) => internal(item) && item.event === 'SessionEnd')
  const notRun = !called && observable && !closing.fired
  closing.outcome =
    unknown && !notRun ? 'unacknowledged' : closing.outcome === 'unacknowledged' ? closing.outcome : 'error'
  const detail = `${result.stderr || result.stdout}`.trim().slice(0, 200)
  queueSessionEndItem(
    session.id,
    session.engine,
    hook,
    notRun
      ? 'did not run: the engine stopped without firing SessionEnd'
      : unknown
        ? 'ran without an execution receipt; whether it finished is unknown'
        : `failed (exit ${result.exitCode}${detail ? `: ${detail}` : ''})`,
  )
}

const noopResult = (): HookExecutionResult => ({
  stdout: '',
  stderr: '',
  exitCode: 0,
  outcome: 'success',
  durationMs: 0,
})
const failResult = (
  stderr: string,
  outcome: HookExecutionResult['outcome'] = 'error',
  durationMs = 0,
  receipt?: HookExecutionResult['receipt'],
): HookExecutionResult => ({ stdout: '', stderr, exitCode: -1, outcome, durationMs, ...(receipt ? { receipt } : {}) })

/** A native callback during closing shares the same receipt and is never rerun. */
export function nativeSessionEnd(
  session: PtySession,
  hookId: string,
  run: () => Promise<HookExecutionResult>,
  reason?: unknown,
): Promise<HookExecutionResult> {
  if (isProcessContinuityStop(session)) return Promise.resolve(noopResult())
  // Their receipts cannot acknowledge the later destruction of the instance.
  if (conversationOnly(session, reason)) return run()
  const closing = sessionClosing(session)
  closing.matched = true
  const previous = closing.native.get(hookId)
  if (previous && (session.teardown || session.isRestarting)) return previous
  const delivery = Promise.resolve()
    .then(run)
    .catch((e) => failResult(String(e)))
    .then((result) => {
      recordResult(session, hookId, result)
      return result
    })
  closing.native.set(hookId, delivery)
  return delivery
}

/** Called after stopping the CLI, for every exit path, including engine switches. */
export function startBridgeSessionEnd(session: PtySession, reason: string): Promise<void> | undefined {
  const closing = sessionClosing(session, reason)
  reason = closing.reason ?? reason
  if (isProcessContinuityStop(session, reason)) return undefined
  if (closing.bridge) return closing.bridge
  const user = closing.hooks.filter(
    (h) => !internal(h) && h.event === 'SessionEnd' && matcherAccepts(h.matcher, reason),
  )
  const hooks = user.filter((h) => h.bridgeHook)
  closing.matched ||= user.length > 0
  for (const hook of user) {
    if (!hook.bridgeHook && !closing.native.has(hook.id))
      recordResult(session, hook.id, failResult('Native CLI exited without a SessionEnd receipt', 'cancelled'), false)
  }
  if (!hooks.length && !closing.native.size) return undefined
  const delivery = Promise.all([
    ...closing.native.values(),
    ...hooks.map(async (hook) => {
      try {
        const result = await dispatchHook(
          session.id,
          hook.id,
          {
            hook_event_name: 'SessionEnd',
            session_id: nativeConversationIdentity(session) ?? session.id,
            cwd: session.cwd,
            reason,
          },
          () => session.ws,
          session.tokenId,
          { cwd: session.cwd },
          { timeoutMs: SESSION_END_TIMEOUT_MS },
        )
        recordResult(session, hook.id, result)
      } catch (error) {
        recordResult(session, hook.id, failResult(String(error)))
      }
    }),
  ]).then(() => {})
  closing.bridge = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      const expired = failResult(
        'SessionEnd delivery budget expired without a receipt',
        'timeout',
        SESSION_END_TIMEOUT_MS,
        'unacknowledged',
      )
      for (const hook of user) recordResult(session, hook.id, expired)
      cancelSessionLocalExecs(session.id)
      resolve()
    }, SESSION_END_TIMEOUT_MS)
    void delivery.finally(() => {
      clearTimeout(timer)
      resolve()
    })
  })
  return closing.bridge
}

export function completeSessionEnd(session: PtySession): SessionEndOutcome {
  const closing = sessionClosing(session)
  if (closing.settled) return closing.outcome
  closing.settled = true
  try {
    if (closing.matched) flushHookNotices(session)
  } finally {
    closing.resolve(closing.outcome)
  }
  return closing.outcome
}
