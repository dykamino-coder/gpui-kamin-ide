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
export const nativePermissionModes: PermissionModes = {
  list: nativeClaudePermissions,
  async change(session, mode, host) {
    if (!isClaudeMode(mode)) return { kind: 'refused', reason: 'Select the requested mode in the native Console.' }
    if (await changeClaudeModeInPlace(session, mode)) return { kind: 'applied' }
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
}
