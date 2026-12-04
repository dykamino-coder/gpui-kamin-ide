import type { JSX } from 'preact'
import { EngineIcon } from '../common/EngineIcon'
import { useState } from 'preact/hooks'
import styles from './ModelDropdown.module.css'
import { Dropdown } from './Dropdown'
import { DropdownTrigger } from './DropdownTrigger'
import { DropdownOption } from './DropdownOption'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId, tabs } from '../../signals/tabs'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { engineInfo } from '../../signals/agent'
const SESSION_MODES: Record<string, string> = {
  default: 'Manual', manual: 'Manual', acceptEdits: 'Accept edits', plan: 'Plan', auto: 'Auto', dontAsk: "Don’t ask", bypassPermissions: 'Bypass permissions',
}

/** What each permission mode does, the same for every engine that offers it. */
const MODE_DESCRIPTIONS: Record<string, string> = {
  default: 'Asks before edits, commands and other tools that need approval.',
  manual: 'Asks before edits, commands and other tools that need approval.',
  acceptEdits: 'Applies file edits without asking; still asks before commands.',
  plan: 'Reads and plans only: no edits, no commands.',
  auto: 'Decides per action whether to ask (the engine’s auto mode).',
  dontAsk: 'Never asks: denies any tool that would need approval.',
  bypassPermissions: 'Runs every tool without asking.',
}
/** A change applies when the chat is idle: its session resumes in the mode. */
const IDLE_NOTE = ' Applies at the next idle prompt.'

/** The last permission mode the chat's history reports for its session. */
function lastReportedMode(tabId: string, engine: string, conversation?: string): string | undefined {
  const entries = jsonlEntriesByTab.value.get(tabId)
  if (!entries || !conversation) return
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i] as { type?: string; mode?: string; permissionMode?: string; engine?: string; sessionId?: string; isSidechain?: boolean } | undefined
    // Rows of another engine (a switched chat) report that engine's modes.
    if (!row || (row.engine !== undefined && row.engine !== engine) || row.isSidechain || row.sessionId !== conversation) continue
    const mode = row.permissionMode ?? (row.type === 'permission-mode' || row.type === 'mode' ? row.mode : undefined)
    if (mode && Object.hasOwn(SESSION_MODES, mode)) return SESSION_MODES[mode]
  }
}

export function PermissionsDropdown(): JSX.Element {
  const [openedFor, setOpenedFor] = useState<string | null>(null)
  const bridge = useBridge()
  const tabId = activeTabId.value
  const tab = tabs.value.find(t => t.id === tabId)
  const info = engineInfo(tab?.engine)
  // An engine with collaboration modes (registry `modes`) instead of the
  // permission modes a server session publishes.
  const collab = info.modes === 'collaboration'
  const target = tab ? JSON.stringify([tab.id, tab.engine, tab.sessionId]) : null
  const open = target !== null && openedFor === target
  const collaboration = tab?.codexCollaboration
  const name = info.name
  const native = !collab && tab?.status === 'connected' ? tab.claudePermissions : undefined
  const selected = native?.selected && Object.hasOwn(SESSION_MODES, native.selected) ? native.selected : undefined
  // Before the session publishes its modes, the last one its history reports.
  const shownMode = selected ? SESSION_MODES[selected] : !native && tab && !collab ? lastReportedMode(tab.id, info.id, tab.conversationId) : undefined
  const label = collab
    ? (collaboration?.selected === 'plan' ? `${info.cliName} · Plan` : collaboration?.selected === 'default' ? `${info.cliName} · Default` : `${info.cliName} mode`)
    : (shownMode ?? `${name} permissions`)
  const close = () => setOpenedFor(null)
  return (
    <Dropdown open={open} onToggle={() => setOpenedFor(open ? null : target)} align="left"
      trigger={<DropdownTrigger icon={collab ? <EngineIcon info={info} /> : 'fa-shield-halved'} label={label} open={open} />}>
      {collab ? <>
        <div class={styles.groupLabel}>{info.cliName} · read-only server sandbox</div>
        {collaboration?.selected === 'plan' && !collaboration.available.includes('default') &&
          <DropdownOption icon="fa-comment" name="Reset to engine default"
            description="Clear the saved Plan override for the next turn." selected={false}
            disabled={!tab?.sessionId || tab.status !== 'connected'}
            onClick={() => { close(); if (tab?.sessionId) bridge.changeCodexCollaboration(tab.id, tab.sessionId, 'default') }} />}
        {collaboration?.available.map(mode =>
          <DropdownOption key={mode} icon={mode === 'plan' ? 'fa-clipboard-list' : 'fa-comment'}
            name={mode === 'plan' ? 'Plan' : 'Default'}
            description={mode === 'plan' ? 'Plan the task on the next turn.' : 'Work on the task on the next turn.'}
            selected={collaboration.selected === mode} disabled={!tab?.sessionId || tab.status !== 'connected'}
            onClick={() => { close(); if (tab?.sessionId) bridge.changeCodexCollaboration(tab.id, tab.sessionId, mode) }} />
        )}
      </> : <>
        <div class={styles.groupLabel}>{info.cliName} permission mode</div>
        {shownMode && !native?.available.some(mode => SESSION_MODES[mode] === shownMode) &&
          <DropdownOption icon="fa-shield-halved" name={shownMode}
            description={`Reported by ${info.cliName}. Use the native Console for this mode.`}
            selected disabled onClick={close} />}
        {native?.available.filter(mode => Object.hasOwn(SESSION_MODES, mode)).map(mode =>
          <DropdownOption key={mode} icon={mode === 'plan' ? 'fa-clipboard-list' : 'fa-shield-halved'} name={SESSION_MODES[mode]!}
            description={(MODE_DESCRIPTIONS[mode] ?? `${name} permission mode.`) + IDLE_NOTE}
            selected={selected === mode} disabled={!tab?.sessionId || selected === mode}
            onClick={() => { close(); if (tab?.sessionId) bridge.changeClaudePermissionMode(tab.id, tab.sessionId, mode) }} />
        )}
        {native?.requested && native.requested !== selected && Object.hasOwn(SESSION_MODES, native.requested) &&
          <div class={styles.notice}>Requested {SESSION_MODES[native.requested]}</div>}
        {native?.reason && <div class={styles.notice}>{native.reason}</div>}
        {info.consoleModeHint && <DropdownOption icon="fa-terminal" name="Change mode in Console"
          description={(shownMode ? `Last reported: ${shownMode}. ` : '') + info.consoleModeHint}
          selected={false} disabled={!tab || tab.status !== 'connected'}
          onClick={() => { close(); if (tab) bridge.openPermissionConsole(tab.id) }} />}
      </>}
    </Dropdown>
  )
}
