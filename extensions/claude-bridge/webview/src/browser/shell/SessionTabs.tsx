//! Горизонтальная полоса чатов. Фокус перемещается независимо от выбора.
import type { TargetedKeyboardEvent } from 'preact'
import { memo } from 'preact/compat'
import { useState } from 'preact/hooks'
import { Button } from '../../components/ui/Button'
import { keepChatWriter } from '../../lib/chat-focus'
import { activeTabId, pinnedTabs, ghostPinnedTabs } from '../../signals/tabs'
import { ActionItem } from '../../components/dropdown/ActionMenu'
import { WorkspaceMenu } from './WorkspaceMenu'
import { togglePinTab, scheduleSaveTabsState } from '../../lib/tabs-persist'
import { sessionNames } from '../../signals/session-names'
import { ChatMark } from './ChatMark'
import { activateSession, closeSession, newSession, renameSession, wakeSession } from './session-actions'
import { letterForChat } from './panel-keys'
import { gap, pitch, rtl, tabSequence, useTabWindow } from './session-tab-window'
import { useTabDrag } from './session-tab-drag'

function forgetSleeping(id: string): void {
  ghostPinnedTabs.value = ghostPinnedTabs.value.filter(pin => pin.id !== id)
  scheduleSaveTabsState()
}

type Menu = { key: string; x: number; y: number; opener: HTMLElement }

// При сдвиге окна внутренние кнопки и SVG нужны только для новых вкладок.
type Row = (typeof tabSequence.value.rows)[number]
const TabContents = memo(function TabContents({ row }: { row: Row }) {
  const { chat, sleeping } = row
  const { id } = chat
  const pinned = sleeping || pinnedTabs.value.has(id)
  const label = sleeping ? 'Unpin and close tab' : pinned ? 'Disconnect (the pinned tab stays)' : 'Close tab'
  return <>
    {sleeping ? <ChatMark chat={chat} pinned /> :
      <Button size="bare" tabIndex={-1} class={'ws-pin' + (pinned ? ' pinned' : '')} aria-label={pinned ? 'Unpin tab' : 'Pin tab'}
        onClick={e => { e.stopPropagation(); togglePinTab(id) }}>
        <ChatMark chat={chat} pinned={pinned} />
      </Button>}
    <span onDblClick={sleeping ? undefined : () => renameSession(id)}>{sessionNames.value.get(id)}</span>
    <Button size="bare" tabIndex={-1} aria-label={label} title={label} onClick={e => {
      e.stopPropagation()
      // Второй щелчок может попасть в крестик на месте вилки или соседней вкладки.
      if (e.detail > 1) return
      if (sleeping) forgetSleeping(id)
      else closeSession(id)
    }}>
      <i class={'fas ' + (pinned && !sleeping ? 'fa-unplug' : 'fa-xmark')} />
    </Button>
  </>
})

export function SessionTabs({ onOpen }: { onOpen?: () => void }) {
  const [menu, setMenu] = useState<Menu | null>(null)
  const [focused, setFocused] = useState<string | null>(null)
  const drag = useTabDrag()
  const sequence = tabSequence.value
  const { rows, positions } = sequence
  const position = (key: string | null) => key === null ? -1 : positions.get(key) ?? -1
  const selected = position(activeTabId.value)
  const current = position(focused ?? menu?.key ?? null)
  const stop = current < 0 ? Math.max(0, selected) : current
  const view = useTabWindow(sequence, selected, stop, position(drag.dragged))
  const target = menu && rows[position(menu.key)]
  const extent = Math.max(0, rows.length * pitch - gap) + 'px'

  function keys(e: TargetedKeyboardEvent<HTMLDivElement>, index: number, open: () => void) {
    const row = rows[index]!
    const tab = e.currentTarget
    if (e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
      const rect = tab.getBoundingClientRect()
      setMenu({ key: row.key, opener: tab, x: rect.left, y: rect.bottom })
    } else if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) {
      if (!row.sleeping) letterForChat(e, row.chat.id, open)
      return
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const delta = (e.key === 'ArrowLeft') !== rtl(view.strip.current!) ? -1 : 1
      view.focus((index + delta + rows.length) % rows.length)
    } else if (e.key === 'Home' || e.key === 'End') {
      view.focus(e.key === 'Home' ? 0 : rows.length - 1)
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const actions = [tab as HTMLElement, ...tab.querySelectorAll('button')]
      const at = actions.indexOf(e.target as HTMLElement)
      const delta = e.key === 'ArrowDown' ? 1 : -1
      actions[(at + delta + actions.length) % actions.length]!.focus({ preventScroll: true })
    } else if (e.target === tab && (e.key === 'Enter' || e.key === ' ')) {
      open()
    } else {
      if (!row.sleeping) letterForChat(e, row.chat.id, open)
      return
    }
    e.preventDefault()
    e.stopPropagation()
  }

  function cell(index: number) {
    const row = rows[index]!
    const { chat, sleeping, key } = row
    const { id } = chat
    function open() {
      if (sleeping) void wakeSession(chat)
      else { activateSession(id); onOpen?.() }
    }
    return <div key={view.slots.get(key)} class={'ws-session-tab' + (sleeping ? ' sleeping' : index === selected ? ' selected' : '')}
      style={{ insetInlineStart: index * pitch + 'px', width: pitch - gap + 'px' }}
      role="tab" aria-selected={index === selected} tabIndex={index === stop ? 0 : -1}
      aria-posinset={index + 1} aria-setsize={rows.length} aria-haspopup="menu"
      aria-keyshortcuts="ArrowDown ArrowUp Shift+F10" data-tab-id={sleeping ? undefined : id} title={chat.cwd}
      draggable={!sleeping} onDragStart={e => { if (!sleeping) drag.start(e, id) }}
      onDragEnd={drag.finish} onClick={open} onMouseDown={e => keepChatWriter(e, 2)}
      onFocusIn={() => setFocused(key)}
      onContextMenu={e => {
        e.preventDefault()
        setMenu({ key, opener: e.currentTarget, x: e.clientX, y: e.clientY })
      }}
      onKeyDown={e => keys(e, index, open)}>
      <TabContents row={row} />
    </div>
  }

  return <>
    <div ref={view.strip} data-strip-viewport="" class="ws-session-tabs" role="tablist" aria-label="Open sessions"
      style={{ width: extent }} onScroll={view.sync}
      onFocusOut={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null) }}
      onDragOver={drag.over} onDragLeave={drag.leave} onDrop={drag.drop}
      onWheel={e => {
        if (!e.deltaX && !e.ctrlKey) e.currentTarget.scrollLeft += rtl(e.currentTarget) ? -e.deltaY : e.deltaY
      }}>
      <div class="ws-tab-track" style={{ width: extent }}>{view.indices.map(cell)}</div>
    </div>
    <Button size="bare" class="ws-icon ws-new-tab" aria-label="New session" title="New session" onClick={() => void newSession(false)}><i class="fas fa-plus" /></Button>
    {menu && target && <div class="ws-session-menu-backdrop" onClick={() => setMenu(null)} onContextMenu={e => { e.preventDefault(); setMenu(null) }}>
      <WorkspaceMenu class="ws-session-menu" label="Session" opener={menu.opener} close={() => setMenu(null)}
        style={{ left: Math.max(0, Math.min(menu.x, window.innerWidth - 210)) + 'px', top: menu.y + 'px' }}>
        {target.sleeping ? <>
          <ActionItem icon="fas fa-plug" onPick={() => { void wakeSession(target.chat); setMenu(null) }}>Resume session</ActionItem>
          <ActionItem icon="fas fa-xmark" onPick={() => { forgetSleeping(target.chat.id); setMenu(null) }}>Unpin and close tab</ActionItem>
        </> : <>
          <ActionItem icon="fas fa-pen" onPick={() => { renameSession(target.chat.id); setMenu(null) }}>Rename session</ActionItem>
          <ActionItem icon="fas fa-thumbtack" onPick={() => { togglePinTab(target.chat.id); setMenu(null) }}>{pinnedTabs.value.has(target.chat.id) ? 'Unpin session' : 'Pin session'}</ActionItem>
          <ActionItem icon="fas fa-xmark" onPick={() => { closeSession(target.chat.id); setMenu(null) }}>Close session</ActionItem>
        </>}
      </WorkspaceMenu>
    </div>}
  </>
}
