import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import styles from './ModelDropdown.module.css'
import { Dropdown } from './Dropdown'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId, tabs } from '../../signals/tabs'
import { DEFAULT_WORKSPACE_PERMISSION, PERMISSION_OPTIONS } from '../../../../server/src/shared/permission-policy'

export function WorkspaceApprovalsDropdown(): JSX.Element {
  const [openedFor, setOpenedFor] = useState<string | null>(null)
  const bridge = useBridge()
  const tab = tabs.value.find(t => t.id === activeTabId.value)
  const target = tab ? JSON.stringify([tab.id, tab.engine, tab.sessionId]) : null
  const open = target !== null && openedFor === target
  const workspace = PERMISSION_OPTIONS.find(o => o.value === (tab?.workspacePermission ?? DEFAULT_WORKSPACE_PERMISSION))
  const close = () => setOpenedFor(null)
  return (
    <Dropdown open={open} onToggle={() => setOpenedFor(open ? null : target)} align="left"
      trigger={<DropdownTrigger icon={workspace?.icon ?? 'fa-shield-halved'} label={`Bridge tools: ${workspace!.name}`} open={open} />}>
      <div class={styles.groupLabel}>Workspace tool approvals</div>
      {PERMISSION_OPTIONS.map(opt =>
        <DropdownOption key={opt.value} icon={opt.icon} name={opt.name} description={opt.description}
          selected={workspace?.value === opt.value} disabled={!tab}
          onClick={() => { close(); if (tab) bridge.changePermissionMode(tab.id, opt.value, tab.sessionId) }} />
      )}
    </Dropdown>
  )
}
