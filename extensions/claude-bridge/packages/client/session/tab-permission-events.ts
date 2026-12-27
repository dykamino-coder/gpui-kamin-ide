import type { PermissionState as TabInfo } from './tab-types.js'
import type { TabPermissions } from './tab-permissions.js'
import { DEFAULT_WORKSPACE_PERMISSION, nativePermission, workspaceMode } from './tab-permissions.js'

export function noteClaudePermissions(permissions: TabPermissions, value: TabInfo['claudePermissions'], id?: string): void {
  // Only an engine with session permission modes has them (an engine
  // with collaboration modes reports those through noteCollaboration).
  if (id === undefined || (id === permissions.host.port.sessionId() && permissions.host.engineModes() === 'session')) {
    const previousMode = permissions.claudePermissions?.selected
    const target = permissions.targetNativeMode()
    // A refused change is kept, not forgotten: its reason stays visible
    // and it is sent again at the next idle point or reason-free report.
    if (value?.reason && target && value.selected !== target) {
      permissions.permissionRetryReason = value.reason
      permissions.appliedPermissionChoice = undefined
    } else if (!target || value?.selected === target) permissions.permissionRetryReason = undefined
    permissions.claudePermissions = value && !value.reason && permissions.permissionRetryReason ? { ...value, reason: permissions.permissionRetryReason } : value
    const info = permissions.host.engines().find((info) => info.id === permissions.host.port.engine())
    // A gateway enforces its native mode through Bridge, so Plan entered
    // in its Console is the Bridge policy too, and leaving it returns.
    // Other engines enforce their own Plan; effectivePermission shows it.
    if (permissions.followsEngine) followEngine(permissions, value?.selected, !!info?.workspacePermissionsFollowMode)
    if (info?.workspacePermissionsFollowMode && value?.selected === 'plan' && previousMode !== 'plan') permissions.enterPlanMode()
    else if (previousMode === 'plan' && value?.selected && value.selected !== 'plan') permissions.finishPlanMode(true)
    else if (info?.workspacePermissionsFollowMode && permissions.permissionChoice?.origin !== 'manual' && !permissions.permissionChoice?.beforePlan
      && value?.selected && value.selected !== 'plan' && previousMode !== value.selected) {
      // Without a manual choice a gateway follows its Console. Its native
      // 'default' delegates to Bridge: that is the default policy, not 'ask'.
      const followed = value.selected === 'default' ? DEFAULT_WORKSPACE_PERMISSION : workspaceMode(value.selected)
      // The engine half names the Console mode only when it maps back to it
      // ('auto' does not), so a later apply never overrides the Console.
      if (followed && permissions.permissionChoice) permissions.permissionChoice = { ...permissions.permissionChoice, workspace: followed,
        engine: nativePermission(followed, true) === value.selected ? followed : undefined }
      if (followed && (permissions.permissionChoice || !permissions.restoredWorkspacePermission)) permissions.setPermissionMode(followed)
    }
    if (!value) permissions.appliedPermissionChoice = undefined
    permissions.settlePendingWorkspace()
    if (value && !value.reason) permissions.applyPermissionChoice()
  }
}

/** The mode the engine restored for a chat opened without a saved choice is
 *  the chat's permission in both layers. Plan and the engine's own 'auto' are
 *  not a choice of Bridge's tools: the next other mode is. */
function followEngine(permissions: TabPermissions, selected: string | undefined, gateway: boolean): void {
  if (!selected || selected === 'plan' || selected === 'auto') return
  const mode = gateway && selected === 'default' ? DEFAULT_WORKSPACE_PERMISSION : workspaceMode(selected)
  if (!mode) return
  permissions.followsEngine = false
  permissions.permissionChoice = { workspace: mode, engine: mode, origin: 'default' }
  if (mode === permissions.permissionMode) permissions.host.workspaceChanged(mode)
  else permissions.setPermissionMode(mode)
}

export function noteCollaboration(permissions: TabPermissions, value: TabInfo['codexCollaboration']): void {
  if (!value || permissions.host.engineModes() === 'collaboration') {
    const previous = permissions.codexCollaboration?.selected
    permissions.codexCollaboration = value
    // A chat now on an engine without session modes has nothing to wait for.
    permissions.settlePendingWorkspace()
    if (value?.selected === 'plan' && previous !== 'plan') permissions.enterPlanMode()
    else if (previous === 'plan' && value?.selected === 'default') permissions.finishPlanMode(true)
    else if (!previous && value?.selected === 'default') permissions.applyPermissionChoice()
  }
}
