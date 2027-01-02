import { Button } from '../../components/ui/Button'
import { keepChatWriter } from '../../lib/chat-focus'
import { activeTabId, tabs, pinnedTabs, topTabsOrder, ghostPinnedTabs } from '../../signals/tabs'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { ActionItem } from '../../components/dropdown/ActionMenu'
import { WorkspaceMenu } from './WorkspaceMenu'
import { togglePinTab, moveTopTab, scheduleSaveTabsState } from '../../lib/tabs-persist'
import { sessionNames } from '../../signals/session-names'
import { ChatMark } from './ChatMark'
import { activateSession, closeSession, newSession, renameSession, wakeSession } from './session-actions'
import { letterForChat } from './panel-keys'

/** The dragged tab goes between the two tabs it was let go at: before the first one
 *  whose middle is to the right of the pointer, and behind the last one otherwise. */
function dropTab(id: string, strip: HTMLElement, x: number): void {
  const shown = [...strip.querySelectorAll<HTMLElement>('[data-tab-id]')]
  const next = shown.find(tab => { const { left, width } = tab.getBoundingClientRect(); return x < left + width / 2 })
  const beside = (next ?? shown.at(-1))?.dataset.tabId
  if (beside) moveTopTab(id, beside, !next)
}

function forgetSleeping(id: string): void {
  ghostPinnedTabs.value = ghostPinnedTabs.value.filter(pin => pin.id !== id)
  scheduleSaveTabsState()
}

/** The sign tells what becomes of the tab: a plug leaves a pinned one asleep in
 *  the strip, a cross takes it away. */
function CloseTab({ id }: { id: string }) {
  const pinned = pinnedTabs.value.has(id)
  const label = pinned ? 'Disconnect (the pinned tab stays)' : 'Close tab'
  return <Button size="bare" aria-label={label} title={label} onClick={e => { e.stopPropagation(); closeSession(id) }}>
    <i class={'fas ' + (pinned ? 'fa-unplug' : 'fa-xmark')} />
  </Button>
}

export function SessionTabs({ onOpen }: { onOpen?: () => void }) {
  const [menu, setMenu] = useState<{ id: string; x: number; y: number } | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const strip = useRef<HTMLDivElement>(null)
  const active = activeTabId.value
  useLayoutEffect(() => {
    strip.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
  }, [active, tabs.value.length])
  const open = (id: string) => { activateSession(id); onOpen?.() }
  const order = topTabsOrder.value
  const list = [...tabs.value].sort((a, b) => {
    const ai = order.indexOf(a.id), bi = order.indexOf(b.id)
    return (ai < 0 ? 100000 : ai) - (bi < 0 ? 100000 : bi) || a.createdAt.localeCompare(b.createdAt)
  })
  return <>
    <div ref={strip} data-strip-viewport="" class="ws-session-tabs" role="tablist" aria-label="Open sessions"
      onDragOver={e => { if (e.dataTransfer?.types.includes('application/x-workspace-session')) e.preventDefault() }}
      onDrop={e => {
        const id = e.dataTransfer?.getData('application/x-workspace-session')
        if (!id) return
        e.preventDefault()
        dropTab(id, e.currentTarget, e.clientX)
      }}
      onWheel={e => { if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY }}>
      {ghostPinnedTabs.value.map(g => <div class="ws-session-tab sleeping" role="tab" aria-selected="false" tabIndex={0} key={'ghost-' + g.id}
        title={g.cwd} onClick={() => void wakeSession(g)}
        onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); void wakeSession(g) } }}
        onContextMenu={e => { e.preventDefault(); forgetSleeping(g.id) }}>
        <ChatMark chat={g} pinned /><span>{sessionNames.value.get(g.id)}</span>
        {/* It stands where the plug was: a double click there must not cost the pin. */}
        <Button size="bare" aria-label="Unpin and close tab" title="Unpin and close tab"
          onClick={e => { e.stopPropagation(); if (e.detail <= 1) forgetSleeping(g.id) }}><i class="fas fa-xmark" /></Button>
      </div>)}
      {list.map(tab => <div key={tab.id} class={'ws-session-tab' + (active === tab.id ? ' selected' : '')}
        role="tab" aria-selected={active === tab.id} tabIndex={0} data-tab-id={tab.id} title={tab.cwd}
        draggable onDragStart={e => { e.dataTransfer?.setData('application/x-workspace-session', tab.id) }}
        onClick={() => open(tab.id)} onDblClick={() => renameSession(tab.id)}
        onMouseDown={e => keepChatWriter(e, 2)}
        onContextMenu={e => { e.preventDefault(); opener.current = e.currentTarget; setMenu({ id: tab.id, x: e.clientX, y: e.clientY }) }}
        onKeyDown={e => {
          if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(tab.id) }
          else letterForChat(e, tab.id, () => open(tab.id))
        }}>
        <Button size="bare" class={'ws-pin' + (pinnedTabs.value.has(tab.id) ? ' pinned' : '')} aria-label={pinnedTabs.value.has(tab.id) ? 'Unpin tab' : 'Pin tab'}
          onClick={e => { e.stopPropagation(); togglePinTab(tab.id) }}>
          <ChatMark chat={tab} pinned={pinnedTabs.value.has(tab.id)} />
        </Button>
        <span>{sessionNames.value.get(tab.id)}</span>
        <CloseTab id={tab.id} />
      </div>)}
    </div>
    <Button size="bare" class="ws-icon ws-new-tab" aria-label="New session" title="New session" onClick={() => void newSession(false)}><i class="fas fa-plus" /></Button>
    {menu && <div class="ws-session-menu-backdrop" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null) }}>
      <WorkspaceMenu class="ws-session-menu" label="Session" opener={opener.current} close={() => setMenu(null)}
        style={{ left: Math.min(menu.x, window.innerWidth - 198), top: menu.y }}>
        <ActionItem icon="fas fa-pen" onPick={() => { renameSession(menu.id); setMenu(null) }}>Rename session</ActionItem>
        <ActionItem icon="fas fa-thumbtack" onPick={() => { togglePinTab(menu.id); setMenu(null) }}>{pinnedTabs.value.has(menu.id) ? 'Unpin session' : 'Pin session'}</ActionItem>
        <ActionItem icon="fas fa-xmark" onPick={() => { closeSession(menu.id); setMenu(null) }}>Close session</ActionItem>
      </WorkspaceMenu>
    </div>}
  </>
}
