// A Claude chat's permission mode changes in the running CLI, the way the
// person changes it in the Console: Shift+Tab steps the CLI's own mode cycle
// and the mode its screen then shows confirms each step (native-mode-control.ts).
// No restart: the turn, the queue and the conversation stay as they are, and
// the prompt cache with them. What the cycle can reach is the engine's
// capability (shared/engine-capabilities.ts modeSwitchInPlace); any other pick
// restarts the CLI on its conversation (session-ws.ts).
import type { PtySession } from '../types/pty'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { NativeModeControl } from './native-mode-control'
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

/** Claude Code 2.1.336 names the running mode under its editor, e.g.
 *  "⏸ manual mode on · ? for shortcuts", "⏵⏵ accept edits on (shift+tab to cycle)"
 *  (its mode table: indicator + " on"). */
const INDICATORS: Readonly<Record<string, string>> = {
  'manual mode': 'default',
  'accept edits': 'acceptEdits',
  'plan mode': 'plan',
  'bypass permissions': 'bypassPermissions',
  'auto mode': 'auto',
  "don't ask": 'dontAsk',
}
const INDICATOR = /^\s*(?:⏸|⏵⏵)\s+(manual mode|accept edits|plan mode|bypass permissions|auto mode|don't ask) on\b/

/** The mode in the service area below the editor's lower rule; nothing above
 *  it (conversation text can quote any footer). */
export function claudeScreenMode(lines: readonly string[]): string | undefined {
  let rule = lines.length - 1
  while (rule >= 0 && !/^\s*─{4,}\s*$/.test(lines[rule]!)) rule--
  if (rule < 0) return undefined
  for (const line of lines.slice(rule + 1)) {
    const match = INDICATOR.exec(line)
    if (match) return INDICATORS[match[1]!]
  }
  return undefined
}

/** Steps a Claude mode cycle has at most: its five modes and the step out of Don't Ask. */
const CYCLE_PRESSES = 6
const controls = new WeakMap<PtySession, NativeModeControl>()
const switching = new WeakSet<PtySession>()

/** Follows the mode the CLI's screen shows and lets the chat change it in
 *  place, for as long as the process lives. */
export function attachClaudeModeControl(
  session: PtySession,
  screen: TerminalInputScreen,
  pty: { write(data: string): void; onExit(listener: () => void): unknown },
): void {
  const ended = new AbortController()
  const control = new NativeModeControl((key) => pty.write(key), ended.signal)
  controls.set(session, control)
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
    if (controls.get(session) === control) controls.delete(session)
  })
}

/** Whether `mode` is on this process's cycle and the chat can take a step now. */
function claudeModeInPlace(session: PtySession, mode: string): boolean {
  const facts = capabilitiesOf(session.engine)?.modeSwitchInPlace
  const control = controls.get(session)
  if (!facts || !control?.current) return false
  const reachable = facts.always.includes(mode) || (facts.bypassLaunch.includes(mode) && claudeBypassLaunched(session))
  return reachable && modeChangeIdle(session, true)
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

/** Changes the running CLI's mode; false when its screen did not confirm it. */
async function switchClaudeModeInPlace(session: PtySession, mode: string): Promise<boolean> {
  const control = controls.get(session)
  if (!control) return false
  switching.add(session)
  try {
    await control.change(mode, AbortSignal.timeout(8_000), CYCLE_PRESSES)
    return true
  } catch {
    return false
  } finally {
    switching.delete(session)
    if (control.current) noteClaudeScreenMode(session, control.current)
  }
}
