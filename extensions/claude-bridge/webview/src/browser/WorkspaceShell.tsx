import { Button } from '../components/ui/Button'
import { Strip } from '../components/ui/Strip'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Panel } from '@kamin/bridge-contracts/workspace-shell'
import { Mark } from '../components/common/Mark'
import { ChatRoot } from '../roots/ChatRoot'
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
import { onBrowserConsoleRequest } from '../lib/webview-api'
import { DraftNotice } from './drafts'
import './shell/workspace-shell.css'
import './shell/workspace-dock.css'

/** Browser frame around the current tool roots; workspace host owns layout. */
export function WorkspaceShell({ signOut }: { signOut: () => void }) {
  useEffect(connectShell, [])
  const frame = useRef<HTMLDivElement>(null)
  const [more, setMore] = useState(false)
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
    if (tabId === activeTabId.peek()) showPanel('console')
  }), [showPanel])
  const restoreLayout = () => {
    updateShell({ type: 'move', panel: 'chat', slot: 'main' })
    updateShell({ type: 'move', panel: 'console', slot: 'bottom' })
    updateShell({ type: 'move', panel: 'agents', slot: 'right' })
  }
  const toggleTheme = () => setTheme(resolvedTheme.value === 'dark' ? 'light' : 'dark')
  const commands: WorkspaceCommand[] = [
    { id: 'session.new', title: 'New session', category: 'Sessions', run: () => newSession(false) },
    { id: 'session.folder', title: 'New session (folder…)', category: 'Sessions', run: () => newSession(true) },
    { id: 'settings', title: 'Open settings', run: showSettings },
    { id: 'sidebar.toggle', title: 'Toggle sessions sidebar', run: toggleSidebar },
    { id: 'layout.restore', title: 'Restore panel layout', run: restoreLayout },
    { id: 'theme.toggle', title: 'Toggle theme', run: toggleTheme },
    { id: 'sign-out', title: 'Sign out', run: signOut },
    ...(['chat', 'console', 'agents'] as const).map(panel => ({ id: 'panel.' + panel,
      title: 'Show ' + ({ chat: 'KBridge Chat', console: 'KBridge Console', agents: 'Agents' })[panel], category: 'Panels', run: () => showPanel(panel) })),
    { id: 'panel.plan', title: 'Show Plan', category: 'Panels', run: () => showPanel('agents', 'plan') },
    { id: 'panel.todos', title: 'Show Todos', category: 'Panels', run: () => showPanel('agents', 'todos') },
    ...tabs.value.map(tab => ({ id: 'session.switch.' + tab.id, title: tab.sessionTitle || tab.label || tab.folderName || 'Session', category: 'Switch session', run: () => activateSession(tab.id) })),
    ...(activeTabId.value ? [
      { id: 'session.pin', title: 'Toggle session pin', category: 'Sessions', run: () => togglePinTab(activeTabId.value!) },
      { id: 'session.rename', title: 'Rename session', category: 'Sessions', run: () => renameSession(activeTabId.value!) },
      { id: 'session.close', title: 'Close session', category: 'Sessions', run: () => closeSession(activeTabId.value!) },
    ] : []),
  ]
  function resizeSidebar(e: PointerEvent) {
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    let width = state.sidebarWidth
    const left = frame.current!.getBoundingClientRect().left + el.closest<HTMLElement>('.ws-sidebar-frame')!.offsetLeft
    const move = (event: PointerEvent) => { width = Math.max(200, Math.min(600, event.clientX - left)); frame.current?.style.setProperty('--ws-sidebar-width', `${width}px`) }
    const end = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', end); el.removeEventListener('pointercancel', end); updateShell({ type: 'resize', sidebarWidth: width }) }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end)
  }
  return <div id="app-wrapper" class={compact ? 'ws-shell ws-compact' : 'ws-shell'} ref={frame} style={{ '--ws-sidebar-width': `${state.sidebarWidth}px` }}>
    <div class="ws-notices" aria-live="polite">{toasts.value.map(notice => <div role="status" key={notice.id}>{notice.engine && <><EngineIcon engine={notice.engine} />{' '}</>}<strong>{notice.title}</strong><p>{notice.message}</p><Button size="icon" variant="ghost" aria-label="Dismiss notification" onClick={() => dismissToast(notice.id)}><i class="fas fa-xmark" /></Button></div>)}</div>
    <header class="ws-topbar">
      <div class="ws-logo" title="KBridge"><Mark size={32} /></div>
      <Button size="bare" class="ws-icon" aria-label="Toggle sessions sidebar" onClick={toggleSidebar}><i class="fas fa-table-columns" /></Button>
      <SessionTabs onOpen={closeDrawer} />
      <Button size="bare" class="ws-command-search" onClick={() => window.dispatchEvent(new CustomEvent('workspace:command-palette'))}><i class="fas fa-magnifying-glass" />Type a command<kbd>Ctrl Shift P</kbd></Button>
      {!compact && <Button size="bare" class="ws-icon" title="Restore panel layout" aria-label="Restore panel layout" onClick={restoreLayout}><i class="fas fa-border-all" /></Button>}
      <Button size="bare" class="ws-icon" title="Toggle theme" aria-label="Toggle theme" onClick={toggleTheme}><i class={'fas ' + (resolvedTheme.value === 'dark' ? 'fa-moon' : 'fa-sun')} /></Button>
    </header>
    <CommandPalette commands={commands} />
    <div class="ws-body">
      <nav class="ws-rail" aria-label="Workspace navigation">
        <Strip items=".ws-rail > button" />
        <Button size="bare" class={'ws-icon' + (settings ? ' selected' : '')} aria-label="Customize" title="Settings" onClick={showSettings}><i class="fas fa-gear" /></Button>
        <Button size="bare" class={'ws-icon' + (!settings && (!compact || drawer) ? ' selected' : '')} aria-label="Sessions and projects" title="Sessions and projects" onClick={() => { sidebarMode.value = 'sessions'; activeCustomizePanel.value = null; if (compact) setDrawer(!drawer || settings); else if (!state.sidebarVisible) updateShell({ type: 'sidebar', visible: true }) }}><i class="fas fa-layer-group" /></Button>
        <Button size="bare" class="ws-icon" aria-label="More workspace actions" onClick={() => setMore(!more)}><i class="fas fa-ellipsis" /></Button>
        {more && <div class="ws-more-menu"><Button size="bare" onClick={() => { window.dispatchEvent(new CustomEvent('workspace:command-palette')); setMore(false) }}>Commands</Button><Button size="bare" onClick={() => { showSettings(); setMore(false) }}>Settings</Button><Button size="bare" onClick={signOut}>Sign out</Button></div>}
      </nav>
      {(compact ? drawer : state.sidebarVisible) && <div class="ws-sidebar-frame">
        <div hidden={settings}><SessionSidebar onOpen={closeDrawer} /></div>
        {settings && settingsPanels.navigation}
        <div class="ws-sidebar-resize" role="separator" aria-label="Resize sessions sidebar" aria-orientation="vertical" tabIndex={0} onPointerDown={resizeSidebar}
          onKeyDown={e => { if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); updateShell({ type: 'resize', sidebarWidth: Math.max(200, Math.min(600, state.sidebarWidth + (e.key === 'ArrowRight' ? 20 : -20))) }) } }} />
      </div>}
      <main class="ws-main" hidden={compact && drawer}>
        <DraftNotice />
        {shellError.value && <div class="ws-layout-error" role="status">{shellError.value}</div>}
        <div class="ws-work-area" hidden={settings}><PanelDock single={compact ? panel : undefined}>{{ chat: <ChatRoot />, console: <WorkspaceConsole requested={compact ? panel === 'console' : Object.values(state.active).includes('console')} />, agents: <AgentsPanel section={section} select={setSection} /> }}</PanelDock></div>
        {settings && <div class="ws-settings-content">{settingsPanels.content}</div>}
      </main>
      <nav class="ws-right-rail" aria-label="Panels">
        <Strip items=".ws-right-rail > button" fixed />
        <Button size="bare" class={panelClass('chat')} title="KBridge Chat" aria-label="Show KBridge Chat" onClick={() => showPanel('chat')}><i class="far fa-comment" /></Button>
        <Button size="bare" class={panelClass('console')} title="KBridge Console" aria-label="Show KBridge Console" onClick={() => showPanel('console')}><i class="fas fa-terminal" /></Button>
        <Button size="bare" class={panelClass('agents')} title="Agents" aria-label="Show Agents" onClick={() => showPanel('agents')}><i class="fas fa-users" /></Button>
      </nav>
    </div>
  </div>
}
