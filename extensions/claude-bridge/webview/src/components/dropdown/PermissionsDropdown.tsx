import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import styles from './ModelDropdown.module.css'
import { Dropdown } from './Dropdown'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { engineInfo } from '../../signals/agent'
import { DEFAULT_WORKSPACE_PERMISSION, PERMISSION_OPTIONS, effectivePermission } from '../../../../server/src/shared/permission-policy'

/** History belongs to the current engine and conversation, never a switched chat. */
function lastReportedMode(tabId: string, engine: string, conversation?: string): string | undefined {
  const entries = jsonlEntriesByTab.value.get(tabId)
  if (!entries || !conversation) return
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i] as { type?: string; mode?: string; permissionMode?: string; engine?: string; sessionId?: string; isSidechain?: boolean } | undefined
    if (!row || (row.engine !== undefined && row.engine !== engine) || row.isSidechain || row.sessionId !== conversation) continue
    const mode = row.permissionMode ?? (row.type === 'permission-mode' || row.type === 'mode' ? row.mode : undefined)
    if (mode) return mode
  }
}

export function PermissionsDropdown(): JSX.Element {
  const [openedFor, setOpenedFor] = useState<string | null>(null)
  const bridge = useBridge()
  const tab = tabs.value.find(t => t.id === activeTabId.value)
  const info = engineInfo(tab?.engine)
  const target = tab ? JSON.stringify([tab.id, tab.engine, tab.sessionId]) : null
  const open = target !== null && openedFor === target
  const native = info.modes === 'session' ? tab?.claudePermissions : undefined
  const policy = effectivePermission(tab?.workspacePermission ?? DEFAULT_WORKSPACE_PERMISSION,
    native?.selected ?? (info.modes === 'session' && tab ? lastReportedMode(tab.id, info.id, tab.conversationId) : undefined), !!info.workspacePermissionsFollowMode)
  const current = PERMISSION_OPTIONS.find(option => option.value === policy)!
  const collaboration = info.modes === 'collaboration' ? tab?.codexCollaboration : undefined
  const close = () => setOpenedFor(null)
  return (
    <Dropdown open={open} onToggle={() => setOpenedFor(open ? null : target)} align="left"
      trigger={<DropdownTrigger icon={current.icon} label={current.name} open={open} />}>
      <div class={styles.groupLabel}>Permissions · engine and Bridge tools</div>
      {PERMISSION_OPTIONS.map(option =>
        <DropdownOption key={option.value} icon={option.icon} name={option.name} description={option.description}
          selected={policy === option.value} disabled={!tab}
          onClick={() => { close(); if (tab) bridge.changePermissionMode(tab.id, option.value, tab.sessionId) }} />
      )}
      {native?.requested && native.requested !== native.selected &&
        <div class={styles.notice}>Engine permission change pending. The current mode stays selected until applied.</div>}
      {native?.reason && <div class={styles.notice}>{native.reason}</div>}
      {info.consoleModeHint && <DropdownOption icon="fa-terminal" name="Change mode in Console"
        description={info.consoleModeHint} selected={false} disabled={!tab || tab.status !== 'connected'}
        onClick={() => { close(); if (tab) bridge.openPermissionConsole(tab.id) }} />}
      {info.modes === 'collaboration' && <>
        <div class={styles.groupLabel}>Task mode</div>
        {(['default', 'plan'] as const).filter(mode => mode === 'default' || collaboration?.available.includes(mode) ||
          (collaboration?.selected ?? 'default') === mode).map(mode =>
          <DropdownOption key={mode} icon={mode === 'plan' ? 'fa-clipboard-list' : 'fa-comment'}
            name={mode === 'plan' ? 'Plan next turn' : 'Work on task'}
            description={mode === 'plan' ? 'Plan the task on the next turn.' : 'Work on the task on the next turn.'}
            selected={(collaboration?.selected ?? 'default') === mode}
            disabled={!tab?.sessionId || tab.status !== 'connected' || (mode !== 'default' && !collaboration?.available.includes(mode))}
            onClick={() => { close(); if (tab?.sessionId) bridge.changeCodexCollaboration(tab.id, tab.sessionId, mode) }} />
        )}
        {!collaboration?.available.length && <div class={styles.notice}>The engine has not offered other task modes. Permissions remain selectable above.</div>}
      </>}
    </Dropdown>
  )
}
