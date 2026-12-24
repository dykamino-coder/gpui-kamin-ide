import type { PtySession } from '../types/pty'
import type { PermissionModes } from './permission-mode-change'
import { changeClaudeModeInPlace } from './claude-mode-switch'
import {
  bypassBeforePlan,
  isClaudeMode,
  observedClaudeMode,
  permissionChangeBlocker,
  pristineClaudeChatId,
  retainClaudeMode,
  nativeClaudePermissions,
  publishClaudePermissions,
} from './claude-permissions'
import { modeChangeIdle } from './permission-modes'
import { nextPrompt, promptClosed } from './prompt-wait'

/** A refused pick and how often it may still be offered to the chat again. */
const refused = new WeakMap<PtySession, { mode: string; left: number }>()
const OFFERS = 3
const PROMPT_WAIT_MS = 10 * 60_000

export const nativePermissionModes: PermissionModes = {
  list: nativeClaudePermissions,
  async change(session, mode, host) {
    if (!isClaudeMode(mode)) return { kind: 'refused', reason: 'Select the requested mode in the native Console.' }
    if (await changeClaudeModeInPlace(session, mode)) {
      refused.delete(session)
      return { kind: 'applied' }
    }
    const pristineId = pristineClaudeChatId(session)
    const reason = permissionChangeBlocker(session, pristineId)
    if (reason) return { kind: 'refused', reason }
    try {
      retainClaudeMode(session, mode)
      session.launchConfig = {
        ...session.launchConfig,
        claudePermissionMode: mode,
        claudeBypassBeforePlan: bypassBeforePlan(session, mode),
        pristineClaudeId: pristineId,
      }
      publishClaudePermissions(session)
      if (observedClaudeMode(session) !== mode) await host.restart()
      return { kind: 'applied' }
    } catch {
      return { kind: 'refused', reason: 'The mode could not be saved. Reconnect using the native Console.' }
    }
  },
  /** `/clear` typed during the change breaks its steps and leaves no turn to
   *  restart on. No turn ends after it either, so without this word the next
   *  message would still run in the mode the person has left. */
  async offerAgain(session, mode, host) {
    if (!isClaudeMode(mode)) return
    const last = refused.get(session)
    const offer = { mode, left: last?.mode === mode ? last.left - 1 : OFFERS }
    refused.set(session, offer)
    if (offer.left <= 0) return
    const wanted = () =>
      refused.get(session) === offer && host.isCurrent() && session.state === 'running' && !promptClosed(session)
    while (wanted() && !modeChangeIdle(session, true)) await nextPrompt(session, PROMPT_WAIT_MS)
    if (wanted()) publishClaudePermissions(session)
  },
}
