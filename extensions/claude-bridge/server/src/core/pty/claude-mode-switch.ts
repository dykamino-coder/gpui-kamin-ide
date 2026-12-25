// A Claude chat's permission mode changes in the running CLI, the way the
// person changes it in the Console: Shift+Tab steps the CLI's own mode cycle
// and the mode its screen then shows confirms each step (native-mode-control.ts).
// No restart: the turn, the queue and the conversation stay as they are, and
// the prompt cache with them. What the cycle can reach is the engine's
// capability (shared/engine-capabilities.ts modeSwitchInPlace); any other pick
// restarts the CLI on its conversation (session-ws.ts).
import type { PtySession } from '../types/pty'
import { lifecycleLog } from '../logging/lifecycle'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { NativeModeControl } from './native-mode-control'
import { withViewport, type ViewportPty } from './pty-viewport'
import type { TerminalInputScreen } from './terminal-input-screen'
import {
  bypassBeforePlan,
  claudeBypassLaunched,
  noteClaudeScreenMode,
  pristineClaudeChatId,
  publishClaudePermissions,
  retainClaudeMode,
  type ClaudeMode,
} from './claude-permissions'
import { modeChangeIdle } from './permission-modes'
import { claudeScreenMode } from './claude-mode-indicator'
import { modeRequiresRestart } from './mode-restart'
import { deliveryGates } from './submission-expansion'

export { claudeScreenMode }

/** Steps a Claude mode cycle has at most: its five modes and the step out of Don't Ask. */
const CYCLE_PRESSES = 6
/** A console this high shows the mode. Claude Code 2.1.354 leaves out the line that
 *  names it below 12 rows with an empty editor; a draft or a queue takes more. */
const MODE_ROWS = 24
const controls = new WeakMap<PtySession, { control: NativeModeControl; pty: ViewportPty }>()
const switching = new WeakSet<PtySession>()

/** Follows the mode the CLI's screen shows and lets the chat change it in
 *  place, for as long as the process lives. */
export function attachClaudeModeControl(
  session: PtySession,
  screen: TerminalInputScreen,
  pty: ViewportPty & { write(data: string): void },
): void {
  const ended = new AbortController()
  const control = new NativeModeControl((key) => pty.write(key), ended.signal)
  controls.set(session, { control, pty })
  const stop = screen.subscribe((facts) => {
    if (!facts.complete || (facts.kind !== 'composer' && facts.kind !== 'busy')) return
    const mode = claudeScreenMode(screen.lines)
    if (!mode) return
    control.observe(mode)
    // The steps of a change pass other modes; only where it ends is the chat's.
    if (!switching.has(session)) noteClaudeScreenMode(session, mode)
  })
  pty.onExit(() => {
    stop()
    ended.abort()
    if (controls.get(session)?.control === control) controls.delete(session)
  })
}

/** Whether `mode` is on this process's cycle and the chat can take a step now. */
function claudeModeInPlace(session: PtySession, mode: string): boolean {
  const facts = capabilitiesOf(session.engine)?.modeSwitchInPlace
  const held = controls.get(session)
  if (!facts || !held) return modeRequiresRestart(session, mode, 'native mode control is unavailable')
  const reachable = facts.always.includes(mode) || (facts.bypassLaunch.includes(mode) && claudeBypassLaunched(session))
  if (!reachable) return modeRequiresRestart(session, mode, 'mode is outside the running cycle')
  if (!modeChangeIdle(session, true)) return modeRequiresRestart(session, mode, 'native mode control is not idle')
  // Reachable and idle, yet the screen never named a mode: say why it restarts.
  if (held.control.current || held.pty.rows < MODE_ROWS) return true
  return modeRequiresRestart(session, mode, 'no mode on screen')
}

/** The chat's pick, applied in the running CLI and kept for its later launches
 *  and cold resume as a restart would keep it. False: not changed in place. */
export async function changeClaudeModeInPlace(session: PtySession, mode: ClaudeMode): Promise<boolean> {
  // One change at a time: a second pick never restarts the CLI under the first.
  if (switching.has(session)) {
    publishClaudePermissions(session, 'The previous mode change is still being applied.')
    return true
  }
  if (!claudeModeInPlace(session, mode)) return false
  // Read before the steps: they pass other modes on the way.
  const bypassBefore = bypassBeforePlan(session, mode)
  const pristineId = pristineClaudeChatId(session)
  if (!(await switchClaudeModeInPlace(session, mode))) return false
  session.launchConfig = {
    ...session.launchConfig,
    claudePermissionMode: mode,
    claudeBypassBeforePlan: bypassBefore,
    ...(pristineId ? { pristineClaudeId: pristineId } : {}),
  }
  try {
    retainClaudeMode(session, mode)
  } catch {
    // No conversation yet: its first transcript retains the launch config's mode.
  }
  publishClaudePermissions(session)
  return true
}

/** A message sent right after a pick runs in the picked mode: it waits for the
 *  steps instead of starting a turn between them. When they fail, the CLI may
 *  stand in a mode nobody picked, so the message goes back to its sender. */
function holdMessages(session: PtySession): (failed?: Error) => void {
  if (deliveryGates.has(session)) return () => undefined
  let resolve = () => {}
  let reject: (failed: Error) => void = () => {}
  const promise = new Promise<void>((done, fail) => ([resolve, reject] = [done, fail]))
  promise.catch(() => undefined) // nobody may be waiting
  deliveryGates.set(session, promise)
  return (failed) => {
    if (deliveryGates.get(session) === promise) deliveryGates.delete(session)
    if (failed) reject(failed)
    else resolve()
  }
}
const NOT_CONFIRMED = 'Not sent: Claude did not confirm the permission mode you picked. Send the message again.'

/** Changes the running CLI's mode; false when its screen did not confirm it. */
async function switchClaudeModeInPlace(session: PtySession, mode: string): Promise<boolean> {
  const held = controls.get(session)
  if (!held) return false
  const { control, pty } = held
  switching.add(session)
  const [from, began] = [control.current, Date.now()]
  const release = holdMessages(session)
  let failed: Error | undefined = new Error(NOT_CONFIRMED)
  try {
    const limit = AbortSignal.timeout(8_000)
    const low = pty.rows < MODE_ROWS
    await withViewport(pty, { rows: MODE_ROWS }, async () => {
      // What a low console showed last can be another mode than the CLI has now.
      if (low) await control.seen(limit)
      await control.change(mode, limit, CYCLE_PRESSES)
    })
    failed = undefined
    return true
  } catch (error) {
    // The one restart that follows is the fallback; its cause stays in the log.
    lifecycleLog('mode_not_confirmed', {
      sessionId: session.id,
      modeFrom: from as ClaudeMode,
      modeSeen: control.current as ClaudeMode,
      modeTarget: mode as ClaudeMode,
      waitedMs: Date.now() - began,
    })
    modeRequiresRestart(
      session,
      mode,
      `${from ?? 'unknown'} -> ${control.current ?? 'unknown'}: ${error instanceof Error ? error.message : String(error)}`,
    )
    return false
  } finally {
    switching.delete(session)
    release(failed)
    if (control.current) noteClaudeScreenMode(session, control.current)
  }
}
