import { nextPrompt, acceptsInput } from './prompt-wait'
import type { EngineDriver, SettingsChange, SettingsOutcome } from './engine-driver'
import { sessionCliControl } from './session-cli-control'
import type { PtySession } from '../types/pty'
import { warnLog } from '../logging'

interface Desired {
  model?: string
  exact?: boolean
  effort?: string
  resolving?: boolean
  revision: number
  waiting?: boolean
  owns: () => boolean
  apply: (outcome: SettingsOutcome) => Promise<void>
}
const desired = new WeakMap<PtySession, Desired>()

/** A pick of this session still waits for the current work to end. */
export const settingsPending = (session: PtySession): boolean => desired.has(session)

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
  if (!driver.settingsAtIdle) return false
  const pending = desired.get(session)
  if (!pending && !working(session)) return false
  const next: Desired = pending ?? { revision: 0, owns, apply }
  next.owns = owns
  next.apply = apply
  // Picking a different model starts with that model's own effort. A later
  // effort pick refines it; an earlier model's effort must not leak into it.
  if ('model' in change) {
    next.model = change.model
    next.exact = change.exact
    delete next.effort
  } else next.effort = change.effort
  next.revision++
  desired.set(session, next)
  if (next.waiting || next.resolving) return true
  const schedule = () => {
    next.waiting = true
    // A receipt may settle without a prompt event. Keep the fallback for that case.
    void nextPrompt(session, 100)
      .then(flush)
      .catch((err) => {
        if (desired.get(session) === next) desired.delete(session)
        warnLog('Deferred settings failed', { sessionId: session.id, error: String(err) })
      })
  }
  const valid = () => acceptsInput(session) && next.owns() && !session.isRestarting
  const flush = async () => {
    next.waiting = false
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
      if (next.model !== undefined) changes.push({ model: next.model, exact: next.exact })
      if (next.effort !== undefined) changes.push({ effort: next.effort })
      for (const pick of changes) {
        outcome = await driver.changeSettings(shadow, pick, () => false)
        if (outcome.kind === 'refused') break
        if (outcome.kind === 'restart') Object.assign(shadow, { model: outcome.model, effort: outcome.effort })
      }
      if (outcome.kind !== 'refused') {
        const unchanged = shadow.model === session.model && shadow.effort === session.effort
        if (next.model !== undefined || !unchanged || outcome.kind !== 'applied')
          outcome = { kind: 'restart', model: shadow.model ?? null, effort: shadow.effort ?? null }
      }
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
