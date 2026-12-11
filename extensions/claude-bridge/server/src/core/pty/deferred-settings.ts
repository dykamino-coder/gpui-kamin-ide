import type { EngineDriver, SettingsChange, SettingsOutcome } from './engine-driver'
import { sessionCliControl } from './session-cli-control'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'

interface Desired {
  model?: string
  effort?: string
  resolving?: boolean
  revision: number
  timer?: ReturnType<typeof setTimeout>
  owns: () => boolean
  apply: (outcome: SettingsOutcome) => Promise<void>
}
const desired = new WeakMap<PtySession, Desired>()
const working = (session: PtySession) =>
  (session.agentInput?.liveWork?.() ?? sessionCliControl(session)?.liveWork()) != null

/** One last desired value, never a queue of model restarts. The owner check
 * cancels a pick when the socket/session that accepted it no longer owns it. */
export function deferSettings(
  session: PtySession,
  driver: EngineDriver,
  change: SettingsChange,
  owns: () => boolean,
  apply: (outcome: SettingsOutcome) => Promise<void>,
): boolean {
  if (!driver.settingsAtIdle || change.typed) return false
  const pending = desired.get(session)
  if (!pending && !working(session)) return false
  const next: Desired = pending ?? { revision: 0, owns, apply }
  next.owns = owns
  next.apply = apply
  // Picking a different model starts with that model's own effort. A later
  // effort pick refines it; an earlier model's effort must not leak into it.
  if ('model' in change) {
    next.model = change.model
    delete next.effort
  } else next.effort = change.effort
  next.revision++
  desired.set(session, next)
  if (next.timer || next.resolving) return true
  const schedule = () => {
    next.timer = setTimeout(
      () =>
        void flush().catch((err) => {
          warnLog('Deferred settings failed', { sessionId: session.id, error: String(err) })
        }),
      100,
    )
    next.timer.unref?.()
  }
  const valid = () => next.owns() && session.state === 'running' && !session.isRestarting
  const flush = async () => {
    next.timer = undefined
    if (desired.get(session) !== next) return
    if (!valid()) {
      desired.delete(session)
      return
    }
    if (working(session)) return schedule()
    next.resolving = true
    const revision = next.revision
    // Resolve through the driver's rules without touching the running CLI.
    // The resulting tuple is applied by ONE restart, even for model + effort.
    const shadow = { ...session }
    let outcome: SettingsOutcome = { kind: 'restart', model: shadow.model ?? null, effort: shadow.effort ?? null }
    try {
      const changes: SettingsChange[] = []
      if (next.model !== undefined) changes.push({ model: next.model })
      if (next.effort !== undefined) changes.push({ effort: next.effort })
      for (const pick of changes) {
        outcome = await driver.changeSettings(shadow, pick, () => false)
        if (outcome.kind === 'refused') break
        if (outcome.kind === 'restart') Object.assign(shadow, { model: outcome.model, effort: outcome.effort })
      }
      if (outcome.kind !== 'refused')
        outcome = { kind: 'restart', model: shadow.model ?? null, effort: shadow.effort ?? null }
    } catch (err) {
      outcome = { kind: 'refused', reason: err instanceof Error ? err.message : String(err) }
    }
    next.resolving = false
    if (!valid()) {
      desired.delete(session)
      return
    }
    if (revision !== next.revision || working(session)) return schedule()
    desired.delete(session)
    await next.apply(outcome)
  }
  schedule()
  return true
}
