import { Button } from '../../components/ui/Button'
import { Strip } from '../../components/ui/Strip'
import { activeTabId, tabs, pinnedTabs, topTabsOrder, ghostPinnedTabs } from '../../signals/tabs'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { escapePriority, useEscapeLayer } from '../../lib/escape-router'
import { togglePinTab, moveTopTab, scheduleSaveTabsState } from '../../lib/tabs-persist'
import { ChatMark } from './ChatMark'
import { activateSession, closeSession, newSession, renameSession, wakeSession } from './session-actions'

export function SessionTabs({ onOpen }: { onOpen?: () => void }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const menuRef = useRef<HTMLDivElement>(null)
  useEscapeLayer(menu !== null, escapePriority.menu, () => { setMenu(null); opener.current?.focus() }, () => menuRef.current)
  const strip = useRef<HTMLDivElement>(null)
  const active = activeTabId.value
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.value.length])
  const order = topTabsOrder.value
  const list = [...tabs.value].sort((a, b) => {
    const ai = order.indexOf(a.id), bi = order.indexOf(b.id)
    return (ai < 0 ? 100000 : ai) - (bi < 0 ? 100000 : bi) || a.createdAt.localeCompare(b.createdAt)
  })
  return <div ref={strip} class="ws-session-tabs" role="tablist" aria-label="Open sessions"
    onWheel={e => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY }}>
    <Strip items=".ws-session-tab,.ws-new-tab" />
    {ghostPinnedTabs.value.map(g => <Button size="bare" class="ws-session-tab sleeping" role="tab" aria-selected="false" key={'ghost-' + g.id}
      title={g.cwd} onClick={() => void wakeSession(g)}
      onContextMenu={e => { e.preventDefault(); ghostPinnedTabs.value = ghostPinnedTabs.value.filter(p => p.id !== g.id); scheduleSaveTabsState() }}>
      <ChatMark chat={g} pinned /><span>{g.title || g.cwd.split('/').pop() || 'Session'}</span>
    </Button>)}
    {list.map(tab => <div key={tab.id} class={'ws-session-tab' + (active === tab.id ? ' selected' : '')}
      role="tab" aria-selected={active === tab.id} tabIndex={0} data-tab-id={tab.id} title={tab.cwd}
      draggable onDragStart={e => { e.dataTransfer?.setData('application/x-workspace-session', tab.id) }}
      onDragOver={e => { if (e.dataTransfer?.types.includes('application/x-workspace-session')) e.preventDefault() }}
      onDrop={e => { e.preventDefault(); const id = e.dataTransfer?.getData('application/x-workspace-session'); if (id) moveTopTab(id, tab.id) }}
      onClick={() => { activateSession(tab.id); onOpen?.() }} onDblClick={() => renameSession(tab.id)}
      onContextMenu={e => { e.preventDefault(); opener.current = e.currentTarget; setMenu({ id: tab.id, x: e.clientX, y: e.clientY }) }}
      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); activateSession(tab.id); onOpen?.() } }}>
      <Button size="bare" class={'ws-pin' + (pinnedTabs.value.has(tab.id) ? ' pinned' : '')} aria-label={pinnedTabs.value.has(tab.id) ? 'Unpin tab' : 'Pin tab'}
        onClick={e => { e.stopPropagation(); togglePinTab(tab.id) }}>
        <ChatMark chat={tab} pinned={pinnedTabs.value.has(tab.id)} />
      </Button>
      <span>{tab.sessionTitle || tab.label || tab.folderName || 'Session'}</span>
      <Button size="bare" aria-label="Close tab" onClick={e => { e.stopPropagation(); closeSession(tab.id) }}><i class="fas fa-xmark" /></Button>
    </div>)}
    <Button size="bare" class="ws-icon ws-new-tab" aria-label="New session" title="New session" onClick={() => void newSession(false)}><i class="fas fa-plus" /></Button>
    {menu && <div class="ws-session-menu-backdrop" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null) }}>
      <div ref={menuRef} class="ws-session-menu" role="menu" style={{ left: Math.min(menu.x, window.innerWidth - 198), top: menu.y }}>
        <Button size="bare" role="menuitem" autoFocus onClick={() => { renameSession(menu.id); setMenu(null) }}>Rename session</Button>
        <Button size="bare" role="menuitem" onClick={() => { togglePinTab(menu.id); setMenu(null) }}>{pinnedTabs.value.has(menu.id) ? 'Unpin session' : 'Pin session'}</Button>
        <Button size="bare" role="menuitem" onClick={() => { closeSession(menu.id); setMenu(null) }}>Close session</Button>
      </div>
    </div>}
  </div>
}
