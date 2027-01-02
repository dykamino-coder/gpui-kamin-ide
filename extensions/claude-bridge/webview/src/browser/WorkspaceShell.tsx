import { ShellDivider } from './shell/ShellDivider'
import { Button } from '../components/ui/Button'
import { sessionNames } from '../signals/session-names'
import { Strip } from '../components/ui/Strip'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ActionItem } from '../components/dropdown/ActionMenu'
import { WorkspaceMenu } from './shell/WorkspaceMenu'
import type { Panel } from '@kamin/bridge-contracts/workspace-shell'
import { Mark } from '../components/common/Mark'
import { ChatRoot } from '../roots/ChatRoot'
import { WorkspaceWelcome } from './shell/WorkspaceWelcome'
import { OpeningDrafts } from './shell/OpeningDrafts'
import { WorkspaceConsole, useSettingsPanels } from './shell/DeferredPanels'
import { AgentsPanel, type AgentSection } from './shell/AgentsPanel'
import { CommandPalette, type WorkspaceCommand } from './shell/CommandPalette'
import { tabs, activeTabId } from '../signals/tabs'
import { togglePinTab } from '../lib/tabs-persist'
import { activateSession, closeSession, newSession, renameSession } from './shell/session-actions'
import { toasts, dismissToast } from '../signals/toasts'
import { EngineIcon } from '../components/common/EngineIcon'
import { sidebarMode, activeCustomizePanel } from '../signals/ui'
import { resolvedTheme, setTheme } from '../theme/apply-theme'
import { SessionSidebar } from './shell/SessionSidebar'
import { SessionTabs } from './shell/SessionTabs'
import { PanelDock, panelCovered } from './shell/PanelDock'
import { useChatInView } from './shell/useChatInView'
import { connectShell, shellError, shellState, updateShell } from './shell/state'
import { chosenByClick, letterForPanel, panelKeys } from './shell/panel-keys'
import { onBrowserConsoleRequest } from '../lib/webview-api'
import { DraftNotice, draftProgress } from './drafts'
import { LostLinkNotice } from '../components/chat-header/LostLinkNotice'
import './shell/workspace-shell.css'
import './shell/workspace-dock.css'

/** What a draft needs to say stands in its own chat. */
const draftNotice = () => <DraftNotice />

/** Browser frame around the current tool roots; workspace host owns layout. */
export function WorkspaceShell({ signOut }: { signOut: () => void }) {
  useEffect(connectShell, [])
  const [more, setMore] = useState(false)
  const moreButton = useRef<HTMLButtonElement>(null)
  const settings = sidebarMode.value === 'customize'
  const state = shellState.value
  // Compact navigation belongs to this view. Never rewrite the shared desktop layout on resize.
  const [screen] = useState(() => window.matchMedia('(max-width: 840px)'))
  const [compact, setCompact] = useState(screen.matches)
  // The compact view shows one panel per session tab: a panel the user opened is still open when they come back.
  const [panels, setPanels] = useState<Record<string, Panel>>({})
  const panel = panels[activeTabId.value ?? ''] ?? 'chat'
  const setPanel = (next: Panel) => setPanels(all => Object.fromEntries([...tabs.peek().filter(tab => tab.id in all).map(tab => [tab.id, all[tab.id]!] as const), [activeTabId.peek() ?? '', next]]))
  const [section, setSection] = useState<AgentSection>('agents')
  const [drawer, setDrawer] = useState(false)
  useChatInView(!settings && !(compact && drawer) && !panelCovered(state, 'chat', compact ? panel : undefined))
  const settingsPanels = useSettingsPanels(settings, compact ? drawer : state.sidebarVisible, () => setDrawer(false))
  useEffect(() => {
    const resize = () => { setCompact(screen.matches); setDrawer(false); setMore(false) }
    screen.addEventListener('change', resize)
    return () => screen.removeEventListener('change', resize)
  }, [screen])
  const closeDrawer = () => setDrawer(false)
  useLayoutEffect(closeDrawer, [activeTabId.value])
  const toggleSidebar = () => compact ? setDrawer(!drawer) : updateShell({ type: 'sidebar', visible: !state.sidebarVisible })
  const showSettings = () => { sidebarMode.value = 'customize'; activeCustomizePanel.value = 'settings'; setDrawer(true) }
  const panelClass = (id: Panel) => compact && !settings && !drawer && panel === id ? 'ws-icon selected' : 'ws-icon'
  const showPanel = useCallback((panel: Panel, section: AgentSection = 'agents') => {
    if (panel === 'agents') setSection(section)
    sidebarMode.value = 'sessions'; activeCustomizePanel.value = null
    if (compact) { setDrawer(false); setPanel(panel) }
    else updateShell({ type: 'activate', panel })
  }, [compact])
  useLayoutEffect(() => onBrowserConsoleRequest(tabId => {
    if (tabId !== activeTabId.peek()) return
    showPanel('console')
    panelKeys.value = 'console'
  }), [showPanel])
  const restoreLayout = () => {
    updateShell({ type: 'move', panel: 'chat', slot: 'main' })
    updateShell({ type: 'move', panel: 'console', slot: 'bottom' })
    updateShell({ type: 'move', panel: 'agents', slot: 'right' })
  }
  const toggleTheme = () => setTheme(resolvedTheme.value === 'dark' ? 'light' : 'dark')
  const commands = (): WorkspaceCommand[] => [
    { id: 'session.new', title: 'New session', category: 'Sessions', run: () => newSession(false) },
    { id: 'session.folder', title: 'New session (folder…)', category: 'Sessions', run: () => newSession(true) },
    { id: 'settings', title: 'Open settings', run: showSettings },
    { id: 'sidebar.toggle', title: 'Toggle sessions sidebar', run: toggleSidebar },
    { id: 'layout.restore', title: 'Restore panel layout', run: restoreLayout },
    { id: 'theme.toggle', title: 'Toggle theme', run: toggleTheme },
    { id: 'sign-out', title: 'Sign out', run: signOut },
    ...(['chat', 'console', 'agents'] as const).map(panel => ({ id: 'panel.' + panel,
      title: 'Show ' + ({ chat: 'KBridge Chat', console: 'KBridge Console', agents: 'Agents' })[panel], category: 'Panels', run: () => showPanel(panel), after: () => { panelKeys.value = panel } })),
    { id: 'panel.plan', title: 'Show Plan', category: 'Panels', run: () => showPanel('agents', 'plan') },
    { id: 'panel.todos', title: 'Show Todos', category: 'Panels', run: () => showPanel('agents', 'todos') },
    ...tabs.value.map(tab => ({ id: 'session.switch.' + tab.id, title: sessionNames.value.get(tab.id)!, category: 'Switch session',
      place: tab.cwd?.split(/[\\/]/).filter(Boolean).pop() ?? '', run: () => activateSession(tab.id) })),
    ...(activeTabId.value ? [
      { id: 'session.pin', title: 'Toggle session pin', category: 'Sessions', run: () => togglePinTab(activeTabId.value!) },
      { id: 'session.rename', title: 'Rename session', category: 'Sessions', run: () => renameSession(activeTabId.value!) },
      { id: 'session.close', title: 'Close session', category: 'Sessions', run: () => closeSession(activeTabId.value!) },
    ] : []),
  ]
  return <div id="app-wrapper" class={compact ? 'ws-shell ws-compact' : 'ws-shell'} style={{ '--ws-sidebar-width': `${state.sidebarWidth}px` }}>
    <div class="ws-notices" aria-live="polite">
      <OpeningDrafts />
      {toasts.value.map(notice => <div role="status" key={notice.id}>{notice.engine && <><EngineIcon engine={notice.engine} />{' '}</>}<strong>{notice.title}</strong><p>{notice.message}</p><Button size="icon" variant="ghost" aria-label="Dismiss notification" onClick={() => dismissToast(notice.id)}><i class="fas fa-xmark" /></Button></div>)}
    </div>
    <header class="ws-topbar">
      <div class="ws-logo" title="KBridge"><Mark size={32} /></div>
      <div class="ws-chat-strip">
        <Strip items=".ws-session-tab,.ws-chat-strip > .ws-icon" />
        <Button size="bare" class="ws-icon" aria-label="Toggle sessions sidebar" onClick={toggleSidebar}><i class="fas fa-table-columns" /></Button>
        <SessionTabs onOpen={closeDrawer} />
      </div>
      <Button size="bare" class="ws-command-search" onClick={() => window.dispatchEvent(new CustomEvent('workspace:command-palette'))}><i class="fas fa-magnifying-glass" />Type a command<kbd>Ctrl Shift P</kbd></Button>
      <div class="ws-window-actions">
        <Strip items=".ws-window-actions > button" />
        {!compact && <Button size="bare" class="ws-icon" title="Restore panel layout" aria-label="Restore panel layout" onClick={restoreLayout}><i class="fas fa-border-all" /></Button>}
        <Button size="bare" class="ws-icon" title="Toggle theme" aria-label="Toggle theme" onClick={toggleTheme}><i class={'fas ' + (resolvedTheme.value === 'dark' ? 'fa-moon' : 'fa-sun')} /></Button>
      </div>
    </header>
    <CommandPalette commands={commands} />
    <div class="ws-body">
      <nav class="ws-rail" aria-label="Workspace navigation">
        <Strip items=".ws-rail > button" />
        <Button size="bare" class={'ws-icon' + (settings ? ' selected' : '')} aria-label="Customize" title="Settings" onClick={showSettings}><i class="fas fa-sliders" /></Button>
        <Button size="bare" class={'ws-icon' + (!settings && (!compact || drawer) ? ' selected' : '')} aria-label="Sessions and projects" title="Sessions and projects" onClick={() => { sidebarMode.value = 'sessions'; activeCustomizePanel.value = null; if (compact) setDrawer(!drawer || settings); else if (!state.sidebarVisible) updateShell({ type: 'sidebar', visible: true }) }}><i class="fas fa-layer-group" /></Button>
        <Button size="bare" class="ws-icon" aria-label="More workspace actions" buttonRef={moreButton} aria-haspopup="menu" aria-expanded={more} onClick={() => setMore(!more)}><i class="fas fa-ellipsis" /></Button>
        {more && <WorkspaceMenu class="ws-more-menu" label="More workspace actions" opener={moreButton.current} close={() => setMore(false)}>
          <ActionItem icon="fas fa-terminal" onPick={() => { window.dispatchEvent(new CustomEvent('workspace:command-palette')); setMore(false) }}>Commands</ActionItem>
          <ActionItem icon="fas fa-sliders" onPick={() => { showSettings(); setMore(false) }}>Settings</ActionItem>
          <ActionItem icon="fas fa-right-from-bracket" onPick={signOut}>Sign out</ActionItem>
        </WorkspaceMenu>}
      </nav>
      {(compact ? drawer : state.sidebarVisible) && <div class="ws-sidebar-frame">
        <div hidden={settings}><SessionSidebar onOpen={closeDrawer} /></div>
        {settings && settingsPanels.navigation}
        <ShellDivider size="sidebarWidth" />
      </div>}
      <main class="ws-main" data-workspace-draft={draftProgress} hidden={compact && drawer}>
        {shellError.value && <div class="ws-layout-error" role="status">{shellError.value}</div>}
        <div class="ws-work-area" hidden={settings}><PanelDock single={compact ? panel : undefined}>{{ chat: <ChatRoot Empty={WorkspaceWelcome} renderAboveInput={draftNotice} />, console: <WorkspaceConsole requested={!settings && !(compact && drawer) && !panelCovered(state, 'console', compact ? panel : undefined)} />, agents: <AgentsPanel section={section} select={setSection} /> }}</PanelDock></div>
        {(settings || !activeTabId.value) && <LostLinkNotice place={settings ? 'settings' : 'welcome'} />}
        {settings && <div class="ws-settings-content">{settingsPanels.content}</div>}
      </main>
      <nav class="ws-right-rail" aria-label="Panels">
        <Strip items=".ws-right-rail > button" fixed />
        {([['chat', 'KBridge Chat', 'far fa-comment'], ['console', 'KBridge Console', 'fas fa-terminal'], ['agents', 'Agents', 'fas fa-users']] as const).map(([id, title, icon]) =>
          <Button key={id} size="bare" class={panelClass(id)} title={title} aria-label={'Show ' + title}
            onKeyDown={event => letterForPanel(event, id, !panelCovered(state, id, compact ? panel : undefined))}
            onClick={event => { showPanel(id); chosenByClick(event, id) }}><i class={icon} /></Button>)}
      </nav>
    </div>
  </div>
}
