// A delivery belongs to the session instance, never to a socket or a grace timer.
import type { PtySession } from '../pty/types'
import { nativeConversationIdentity } from '../pty/session-conversation-identity'
import { listSession } from './registry'
import { dispatchHook } from './dispatcher'
import { queueHookExecutionNotice, flushHookNotices, queueSessionEndNotice } from './hook-notices'
import { cancelSessionLocalExecs } from './dispatcher'
import type { HookExecutionResult, RegisteredHook } from './types'
import { matcherAccepts } from './tool-names'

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
}
const closings = new WeakMap<PtySession, Closing>()
// One budget for the old instance, not ten minutes per user command.
export const SESSION_END_TIMEOUT_MS = 60_000

export function sessionClosing(session: PtySession, reason?: string): Closing {
  let closing = closings.get(session)
  if (!closing) {
    let resolve!: Closing['resolve']
    const done = new Promise<SessionEndOutcome>((finish) => {
      resolve = finish
    })
    closing = { done, resolve, native: new Map(), outcome: 'success', hooks: listSession(session.id) }
    closings.set(session, closing)
  }
  closing.reason ??= reason
  return closing
}

function recordResult(session: PtySession, hookId: string, result: HookExecutionResult): void {
  if (result.outcome === 'success' && result.exitCode === 0) return
  const closing = sessionClosing(session)
  if (closing.settled) return
  const unknown =
    result.receipt === 'unacknowledged' ||
    (result.receipt !== 'acknowledged' && (result.outcome === 'timeout' || result.outcome === 'cancelled'))
  closing.outcome = unknown ? 'unacknowledged' : closing.outcome === 'unacknowledged' ? closing.outcome : 'error'
  const hook = closing.hooks.find((item) => item.id === hookId)
  if (hook) {
    queueHookExecutionNotice(
      session.id,
      hook,
      unknown
        ? 'SessionEnd has no execution receipt; it will not be retried automatically'
        : `SessionEnd failed (${result.outcome}, exit ${result.exitCode}): ${result.stderr || result.stdout}`,
    )
    flushHookNotices(session)
  }
}

/** A native callback during closing shares the same receipt and is never rerun. */
export function nativeSessionEnd(
  session: PtySession,
  hookId: string,
  run: () => Promise<HookExecutionResult>,
  reason?: unknown,
): Promise<HookExecutionResult> {
  // These commands end a native conversation, but leave this CLI instance alive.
  // Their receipts cannot acknowledge the later destruction of the instance.
  if (!session.teardown && !session.isRestarting && (reason === 'clear' || reason === 'resume')) return run()
  const closing = sessionClosing(session)
  closing.matched = true
  const previous = closing.native.get(hookId)
  if (previous && (session.teardown || session.isRestarting)) return previous
  const delivery = Promise.resolve()
    .then(run)
    .catch((error): HookExecutionResult => ({
      stdout: '',
      stderr: String(error),
      exitCode: -1,
      outcome: 'error',
      durationMs: 0,
    }))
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
  if (closing.bridge) return closing.bridge
  const hooks = closing.hooks.filter(
    (h) => h.bridgeHook && h.event === 'SessionEnd' && matcherAccepts(h.matcher, reason),
  )
  closing.matched ||= closing.hooks.some((h) => h.event === 'SessionEnd' && matcherAccepts(h.matcher, reason))
  for (const hook of closing.hooks) {
    if (
      hook.event === 'SessionEnd' &&
      !hook.bridgeHook &&
      matcherAccepts(hook.matcher, reason) &&
      !closing.native.has(hook.id)
    )
      recordResult(session, hook.id, {
        stdout: '',
        stderr: 'Native CLI exited without a SessionEnd receipt',
        exitCode: -1,
        outcome: 'cancelled',
        durationMs: 0,
      })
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
        recordResult(session, hook.id, {
          stdout: '',
          stderr: String(error),
          exitCode: -1,
          outcome: 'error',
          durationMs: 0,
        })
      }
    }),
  ]).then(() => {})
  closing.bridge = new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      recordResult(session, hooks[0]?.id ?? '', {
        stdout: '',
        stderr: 'SessionEnd delivery budget expired without a receipt',
        exitCode: -1,
        outcome: 'timeout',
        durationMs: SESSION_END_TIMEOUT_MS,
        receipt: 'unacknowledged',
      })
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
    if (closing.matched) {
      queueSessionEndNotice(session.id, closing.outcome)
      flushHookNotices(session)
    }
  } finally {
    closing.resolve(closing.outcome)
  }
  return closing.outcome
}
