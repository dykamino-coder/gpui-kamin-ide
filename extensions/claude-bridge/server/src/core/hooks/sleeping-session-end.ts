// Deferred SessionEnd delivery for a hibernated chat. Hibernation stops the
// engine process without ending the user's conversation; if the sleeping chat
// is later closed (explicitly, replaced, or abandoned past the detach grace),
// its snapshotted user SessionEnd hooks run once here.

import type { WebSocket as WS } from 'ws'
import { eventBus } from '../events/bus'
import type { PtySession } from '../types/pty'
import { conversationIdentityStamp, nativeConversationIdentity } from '../pty/session-conversation-identity'
import { callHook } from './background-hooks'
import { cancelSessionLocalExecs } from './dispatcher'
import { clearHookNotices, flushHookNotices, queueSessionEndItem } from './hook-notices'
import { removeSessionHooks, restoreSessionHooks } from './registry'
import { SESSION_END_TIMEOUT_MS, snapshotSessionHooks } from './session-end'
import { matcherAccepts } from './tool-names'
import type { HookExecutionResult, RegisteredHook } from './types'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.hooks.sleeping-session-end')

export interface SleepingSessionEnd {
  /** Run the snapshotted SessionEnd hooks once for a real close. */
  run(reason: string): Promise<void>
  /** Cancel deferred SessionEnd when the sleeping chat wakes or continues. */
  cancel(): void
  /** Run the hooks after `graceMs` unless the conversation goes on in another
   *  session before that; that session then ends with hooks of its own. */
  runUnlessContinued(graceMs: number, waitStop: Promise<void>, isContinued: () => boolean): void
}

/** A chat that never started has no session to end. */
export const NO_SESSION_END: SleepingSessionEnd = {
  run: async () => {},
  cancel: () => {},
  runUnlessContinued: () => {},
}

function formatFailure(result: HookExecutionResult): string {
  if (result.receipt === 'unacknowledged') {
    return 'ran without an execution receipt; whether it finished is unknown'
  }
  const detail = `${result.stderr || result.stdout}`.trim().slice(0, 200)
  return `failed (exit ${result.exitCode}${detail ? `: ${detail}` : ''})`
}

export function captureSleepingSessionEnd(session: PtySession, getWs: () => WS | null): SleepingSessionEnd {
  const hooks = snapshotSessionHooks(session).filter((h) => h.source.kind !== 'bridge' && h.event === 'SessionEnd')
  const sessionId = session.id
  const engine = session.engine
  const cwd = session.cwd
  const tokenId = session.tokenId
  const conversationId = nativeConversationIdentity(session) ?? session.id
  const noticeTarget = { id: sessionId, conversation: session.conversation }
  const noticeIdentity = conversationIdentityStamp(session)

  let settled = false
  let pending: Promise<void> | null = null
  let disconnectTimer: ReturnType<typeof setTimeout> | null = null
  let offCreated: (() => void) | undefined

  const clearTimer = () => {
    offCreated?.()
    offCreated = undefined
    if (!disconnectTimer) return
    clearTimeout(disconnectTimer)
    disconnectTimer = null
  }

  const run = (reason: string): Promise<void> => {
    clearTimer()
    if (pending) return pending
    if (settled) return Promise.resolve()
    settled = true

    const matched = hooks.filter((h) => !h.retired && matcherAccepts(h.matcher, reason))
    if (!matched.length) return Promise.resolve()

    const mine = new Set<RegisteredHook>(matched)
    const answered = new Set<string>()
    restoreSessionHooks(sessionId, matched)

    const record = (hook: RegisteredHook, result: HookExecutionResult) => {
      if (answered.has(hook.id)) return
      answered.add(hook.id)
      if (result.outcome === 'success') return
      queueSessionEndItem(sessionId, engine, hook, formatFailure(result))
    }

    const delivery = Promise.all(
      matched.map(async (hook) => {
        try {
          const result = await callHook(
            sessionId,
            hook.id,
            {
              hook_event_name: 'SessionEnd',
              session_id: conversationId,
              cwd,
              reason,
            },
            getWs,
            tokenId,
            { cwd },
            { timeoutMs: SESSION_END_TIMEOUT_MS },
          )
          record(hook, result)
        } catch (error) {
          record(hook, { stdout: '', stderr: String(error), exitCode: -1, outcome: 'error', durationMs: 0 })
        }
      }),
    ).then(() => {})

    pending = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        const expired: HookExecutionResult = {
          stdout: '',
          stderr: 'SessionEnd delivery budget expired without a receipt',
          exitCode: -1,
          outcome: 'timeout',
          durationMs: SESSION_END_TIMEOUT_MS,
          receipt: 'unacknowledged',
        }
        for (const hook of matched) record(hook, expired)
        cancelSessionLocalExecs(sessionId)
        resolve()
      }, SESSION_END_TIMEOUT_MS)
      void delivery.finally(() => {
        clearTimeout(timer)
        resolve()
      })
    }).finally(() => {
      try {
        // Normal teardown ran at hibernation, before these failures existed.
        // Retain only the log reference and identity, never the stopped PTY.
        flushHookNotices({ ...noticeTarget, ws: getWs() }, noticeIdentity)
      } finally {
        clearHookNotices(sessionId)
        removeSessionHooks(sessionId, (hook) => mine.has(hook))
      }
    })

    return pending
  }

  const cancel = () => {
    clearTimer()
    settled = true
  }

  const runUnlessContinued = (graceMs: number, waitStop: Promise<void>, isContinued: () => boolean) => {
    if (settled || disconnectTimer) return
    // At once, not only at the deadline: it may have gone on and ended by then.
    offCreated = eventBus.on('session:created', () => void (isContinued() && cancel()))
    disconnectTimer = setTimeout(() => {
      clearTimer()
      if (settled || isContinued()) return
      void waitStop.then(() => {
        if (settled || isContinued()) return
        return run('detach_grace')
      })
    }, graceMs)
    disconnectTimer.unref?.()
  }

  return { run, cancel, runUnlessContinued }
}
