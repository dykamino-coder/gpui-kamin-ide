import type { PermissionModes } from './permission-mode-change'
import { engineModeChangeBlocker, retainEngineMode, selectedEngineMode } from './permission-modes'
import { notifyAfterPreparation } from './session-input-coordinator'
import { publishClaudePermissions } from './claude-permissions'
import { modeRequiresRestart } from './mode-restart'
export const launchPermissionModes: PermissionModes = {
  list(session, reason) {
    return session.permissionModes
      ? {
          available: [...session.permissionModes],
          selected: selectedEngineMode(session),
          requested: session.launchConfig?.permissionMode,
          reason,
        }
      : undefined
  },
  async change(session, requested, host) {
    const mode = typeof requested === 'string' ? requested : ''
    const reason = engineModeChangeBlocker(session, mode)
    if (reason) {
      if (session.permissionModes?.includes(mode))
        notifyAfterPreparation(session, () => {
          if (host.isCurrent() && !engineModeChangeBlocker(session, mode)) publishClaudePermissions(session)
        })
      return { kind: 'refused', reason }
    }
    if (selectedEngineMode(session) === mode) {
      publishClaudePermissions(session)
      return { kind: 'applied' }
    }
    try {
      retainEngineMode(session, mode)
    } catch {
      return { kind: 'refused', reason: 'The mode could not be saved.' }
    }
    session.launchConfig = { ...session.launchConfig, permissionMode: mode }
    publishClaudePermissions(session)
    modeRequiresRestart(session, mode, 'mode is selected at launch')
    await host.restart()
    return { kind: 'applied' }
  },
}
