import type { StartFrameFields } from './start.js'
import { DEFAULT_WORKSPACE_PERMISSION, PERMISSION_RESET_NOTICE, nativePermission, permissionSelection, workspacePermission as workspaceMode, type PermissionSelection } from './permission-policy.js'
import type { PolicyMessage as ClientMessage } from './tab-ports.js'
import type { AgentEngine, AgentEngineInfo } from './engine-description.js'
import type { ConnectionConfig, PermissionState as TabInfo, WorkspacePermissionMode } from './tab-types.js'
import { changeCodexCollaboration, syncWorkspacePermission } from './connection-permission-sync.js'
import type { PermissionDecision } from './permission-policy.js'
interface PendingMcpExecution {
  finishPermissionHook?: (ask: boolean, reason?: string) => void
  finishTaskHook?: (allowed: boolean, reason?: string) => void
}
type PendingPermissionDecision = PermissionDecision | 'cancelled' | 'disconnected'
import { noteClaudePermissions, noteCollaboration } from './tab-permission-events.js'
import type { SentRecord } from './sent-record.js'
import type { StartFields, TabPort } from './tab-ports.js'
export { DEFAULT_WORKSPACE_PERMISSION, nativePermission, workspacePermission as workspaceMode } from './permission-policy.js'
export type { PermissionSelection } from './permission-policy.js'
type PermissionMode = WorkspacePermissionMode
export interface PermissionHost {
  port: TabPort
  autoAskStoredWithoutOrigin(engine: AgentEngine | undefined): boolean
  authenticated(): boolean
  engineModes(): AgentEngineInfo['modes']
  engines(): readonly AgentEngineInfo[]
  conversationId(): string | null
  sendRaw(msg: ClientMessage): void
  pendingMcpCalls: Map<string, PendingMcpExecution>
  pendingPermissions: Map<string, (decision: PendingPermissionDecision) => void>
  workspaceChanged(mode: WorkspacePermissionMode): void
  infoChanged(): void
}
export class TabPermissions implements StartFields {
  permissionMode: PermissionMode = DEFAULT_WORKSPACE_PERMISSION
  permissionChoice: PermissionSelection | undefined
  permissionResetNotice = false
  restoredWorkspacePermission = false
  /** An existing chat whose permission this client does not know: its engine's
   *  reported mode is the chat's, never the default of a new chat. That default
   *  was filed for every chat, alone or as a choice nobody made: it says nothing
   *  about the chat. A stricter filed value is kept. */
  followsEngine = false
  appliedPermissionChoice: string | undefined
  permissionRetryReason: string | undefined
  workspaceAwaitsEngine = false
  claudePermissions: TabInfo['claudePermissions']
  codexCollaboration: TabInfo['codexCollaboration']
  constructor(readonly host: PermissionHost, config: ConnectionConfig, restoredPermission?: unknown, restoredSelection?: unknown,
    resumed = false) {
    if (restoredPermission !== undefined) {
      this.restoredWorkspacePermission = true
      this.permissionMode = workspaceMode(restoredPermission) ?? 'ask'
    }
    this.permissionChoice = permissionSelection(restoredSelection)
    // PR 1397 wrote Antigravity's automatic 'ask' without recording its origin.
    // Migrate legacy Antigravity metadata without a saved origin to the default
    // policy, and emit the reset notice only when the effective mode changes.
    if (
      !this.permissionChoice &&
      host.autoAskStoredWithoutOrigin(config.engine) &&
      (restoredPermission === 'ask' || restoredPermission === DEFAULT_WORKSPACE_PERMISSION)
    ) {
      const effectiveBeforeReset = this.permissionMode
      this.permissionChoice = { workspace: DEFAULT_WORKSPACE_PERMISSION, engine: DEFAULT_WORKSPACE_PERMISSION, origin: 'default' }
      this.permissionResetNotice = effectiveBeforeReset !== DEFAULT_WORKSPACE_PERMISSION
    }
    const filed = this.permissionChoice
    this.followsEngine = resumed && (filed ? filed.origin === 'default' && !filed.beforePlan && !this.permissionResetNotice && filed.workspace === DEFAULT_WORKSPACE_PERMISSION
      : restoredPermission === undefined || restoredPermission === DEFAULT_WORKSPACE_PERMISSION)
    if (this.followsEngine) this.permissionChoice = undefined
    if (!this.permissionChoice && restoredPermission === undefined && !resumed)
      this.permissionChoice = { workspace: DEFAULT_WORKSPACE_PERMISSION, engine: DEFAULT_WORKSPACE_PERMISSION, origin: 'default' }
    if (this.permissionChoice) this.permissionMode = this.permissionChoice.workspace
  }

  changeClaudePermissionMode(mode: string, sessionId: string): void {
    // Any engine whose server session publishes permission modes: only such a
    // session has them (the engine's own are dropped on an engine change).
    if (!this.host.authenticated() || !sessionId || sessionId !== this.host.port.sessionId()) return
    if (this.claudePermissions?.available.includes(mode))
      this.host.port.send({
        type: 'session:change-claude-permission-mode',
        sessionId,
        mode,
      })
  }

  changeCodexCollaboration(mode: string, sessionId: string): void {
    if (!this.host.authenticated()) return
    changeCodexCollaboration(mode, sessionId, this.host.port.sessionId(), this.codexCollaboration, msg => this.host.port.send(msg))
  }

  getWorkspacePermission(): PermissionMode {
    return this.permissionMode
  }

  setPermissionMode(value: string): boolean {
    const mode = workspaceMode(value)
    if (!mode) return false
    if (mode !== this.permissionMode) {
      this.permissionMode = mode
      if (this.host.authenticated())
        syncWorkspacePermission(this.host.port.sessionId(), mode, msg => this.host.sendRaw(msg))
      for (const call of this.host.pendingMcpCalls.values()) {
        call.finishPermissionHook?.(false, 'Permission mode changed')
        call.finishTaskHook?.(false, 'Permission mode changed')
      }
      for (const respond of [...this.host.pendingPermissions.values()]) respond('cancelled')
      this.host.workspaceChanged(mode)
      this.host.infoChanged()
    }
    return true
  }

  selectPermissionMode(value: string, workspaceOnly = false): boolean {
    const mode = workspaceMode(value)
    if (!mode) return false
    const previous = this.permissionChoice
    const beforePlan = mode === 'readOnly'
      ? previous?.beforePlan ?? { workspace: this.permissionMode, engine: previous?.engine }
      : undefined
    this.permissionChoice = { workspace: mode, engine: workspaceOnly ? (previous?.engine ?? this.permissionMode) : mode, origin: 'manual',
      ...(beforePlan ? { beforePlan } : {}) }
    this.permissionResetNotice = false
    this.followsEngine = false
    if (!workspaceOnly) {
      this.appliedPermissionChoice = undefined
      this.permissionRetryReason = undefined
    }
    // A Console choice is one change of both layers: while the engine has not
    // run the new mode (it restarts for it, or refused: busy), Bridge's tools
    // keep theirs too. The choice stays pending and applies with the engine.
    this.workspaceAwaitsEngine = !workspaceOnly && this.engineMustConfirm()
    if (this.workspaceAwaitsEngine) this.host.infoChanged()
    else {
      const changed = mode !== this.permissionMode
      this.setPermissionMode(mode)
      if (!changed) this.host.workspaceChanged(mode)
    }
    if (!workspaceOnly) this.applyPermissionChoice()
    return true
  }

  engineMustConfirm(): boolean {
    if (this.host.engineModes() !== 'session') return false
    const target = this.targetNativeMode()
    const engine = this.claudePermissions
    return !!target && !!engine?.available.includes(target) && engine.selected !== target
  }

  settlePendingWorkspace(): void {
    if (!this.workspaceAwaitsEngine || this.engineMustConfirm()) return
    this.workspaceAwaitsEngine = false
    const mode = this.permissionChoice?.workspace
    if (!mode) return
    const changed = mode !== this.permissionMode
    this.setPermissionMode(mode)
    if (!changed) this.host.workspaceChanged(mode)
  }

  permissionPending(): boolean {
    return this.workspaceAwaitsEngine
  }

  targetNativeMode(): string | undefined {
    if (!this.permissionChoice?.engine) return
    const info = this.host.engines().find(info => info.id === this.host.port.engine())
    return nativePermission(this.permissionChoice.engine, !!info?.workspacePermissionsFollowMode)
  }

  retryPermissionChoice(): void {
    if (!this.permissionRetryReason) return
    this.appliedPermissionChoice = undefined
    this.applyPermissionChoice()
  }

  enterPlanMode(): void {
    const choice = this.permissionChoice
    if (choice?.beforePlan) return
    this.permissionChoice = { workspace: 'readOnly', engine: 'readOnly', origin: choice?.origin ?? 'manual',
      beforePlan: { workspace: this.permissionMode, engine: choice?.engine } }
    this.appliedPermissionChoice = undefined
    if (this.permissionMode === 'readOnly') this.host.workspaceChanged('readOnly')
    else this.setPermissionMode('readOnly')
  }

  applyPermissionChoice(): void {
    if (!this.host.authenticated()) return
    const sessionId = this.host.port.sessionId()
    if (this.host.engineModes() === 'collaboration') {
      const state = this.codexCollaboration
      if (!state || !sessionId) return
      // A saved Console choice may predate the separate engine selector.
      // A tools-only choice keeps the Console policy it was made under.
      const policy = this.permissionChoice?.engine ?? this.permissionMode
      const target = policy === 'readOnly' ? 'plan' : 'default'
      const key = JSON.stringify([this.host.port.engine(), sessionId, target])
      if (target !== state.selected && this.appliedPermissionChoice !== key) {
        this.appliedPermissionChoice = key
        this.changeCodexCollaboration(target, sessionId)
      }
      return
    }
    if (!this.permissionChoice?.engine || this.host.engineModes() !== 'session') return
    const mode = this.targetNativeMode()!
    const key = JSON.stringify([this.host.port.engine(), sessionId, mode])
    if (!sessionId || !this.claudePermissions?.available.includes(mode) || this.appliedPermissionChoice === key) return
    this.appliedPermissionChoice = key
    if (this.claudePermissions.selected !== mode) this.changeClaudePermissionMode(mode, sessionId)
  }

  getPermissionSelection(): PermissionSelection | undefined {
    return this.permissionChoice
  }

  finishPlanMode(nativeExit = false): void {
    const before = this.permissionChoice?.beforePlan
    if (!before) return
    const { beforePlan: _done, ...rest } = this.permissionChoice!
    this.permissionChoice = { ...rest, workspace: before.workspace, engine: before.engine }
    this.setPermissionMode(before.workspace)
    this.host.workspaceChanged(this.permissionMode)
    // Both layers return to the pre-Plan state. A busy engine refuses the
    // native half; that refusal is retried at the next idle point.
    this.appliedPermissionChoice = undefined
    if (!nativeExit) this.applyPermissionChoice()
    this.host.infoChanged()
  }

  permissionNotice(): SentRecord[] {
    return this.permissionResetNotice ? [{ type: 'system', subtype: 'permissions_reset',
      uuid: `permissions-reset:${this.host.conversationId() ?? this.host.port.tabId()}`, content: PERMISSION_RESET_NOTICE }] : []
  }

  startFields(): StartFrameFields { return { workspacePermission: this.permissionMode } }
  onSessionStarted(_frame?: unknown): void {
    syncWorkspacePermission(this.host.port.sessionId(), this.permissionMode, msg => this.host.sendRaw(msg))
    if (this.permissionChoice) this.host.workspaceChanged(this.permissionMode)
    this.applyPermissionChoice()
  }
  noteClaudePermissions(value: TabInfo['claudePermissions'], id?: string): void { noteClaudePermissions(this, value, id) }
  noteCollaboration(value: TabInfo['codexCollaboration']): void { noteCollaboration(this, value) }
}
