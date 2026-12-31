import { ShellDivider } from './ShellDivider'
import { Button } from '../../components/ui/Button'
import { Strip } from '../../components/ui/Strip'
import type { ComponentChildren } from 'preact'
import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { Panel, ShellState, Slot } from '@kamin/bridge-contracts/workspace-shell'
import { shellState, updateShell } from './state'
import { chosenByClick, focusPanel, letterForPanel, panelKeys } from './panel-keys'
import { ActionItem } from '../../components/dropdown/ActionMenu'
import { WorkspaceMenu } from './WorkspaceMenu'

const titles: Record<Panel, string> = { chat: 'KBridge Chat', console: 'KBridge Console', agents: 'Agents' }
const icons: Record<Panel, string> = { chat: 'fa-comment', console: 'fa-terminal', agents: 'fa-users' }
const moveIcons: Record<Slot, string> = { main: 'fas fa-arrow-up', right: 'fas fa-arrow-right', bottom: 'fas fa-arrow-down' }
const slots: Slot[] = ['main', 'bottom', 'right']

/** Whether the dock covers a panel with another one. `single`: the only panel of a narrow window. */
export const panelCovered = (state: ShellState, panel: Panel, single?: Panel): boolean =>
  single ? single !== panel : !slots.some(slot => state.active[slot] === panel)

/** One mounted instance per tool: moving panels never remounts the chat listeners. */
export function PanelDock({ children, single }: { single?: Panel; children: Record<Panel, ComponentChildren> }) {
  const state = shellState.value
  const [menu, setMenu] = useState<Slot | null>(null)
  const opener = useRef<HTMLButtonElement | null>(null)
  const [dragging, setDragging] = useState<Panel | null>(null)
  const hasRight = state.panels.right.length > 0
  const hasBottom = state.panels.bottom.length > 0
  const keys = panelKeys.value
  useLayoutEffect(() => {
    if (!keys || panelCovered(state, keys, single)) return
    panelKeys.value = null
    focusPanel(keys)
  }, [keys, state, single])
  const panelSlot = (panel: Panel) => slots.find(slot => state.panels[slot].includes(panel))!
  return <div class={'ws-dock' + (hasRight ? ' has-right' : '') + (hasBottom ? ' has-bottom' : '') + (dragging ? ' docking' : '')}
    style={{ '--ws-main-ratio': `${state.mainRatio}fr`, '--ws-bottom-ratio': `${1 - state.mainRatio}fr`, '--ws-right-width': `${state.rightWidth}px` }}>
    {slots.map(slot => <div class={'ws-slot-header ws-slot-' + slot} key={slot}>
      <Strip items=".ws-panel-tab,.ws-slot-header > .ws-icon" />
      <div data-strip-viewport="" class="ws-panel-tabs" role="tablist" aria-label={slot + ' panels'}>{state.panels[slot].map(panel =>
        <Button size="bare" class={'ws-panel-tab' + (state.active[slot] === panel ? ' selected' : '')} role="tab" aria-selected={state.active[slot] === panel}
          draggable onDragStart={e => { setDragging(panel); e.dataTransfer?.setData('application/x-workspace-panel', panel) }} onDragEnd={() => setDragging(null)}
          onKeyDown={e => letterForPanel(e, panel, state.active[slot] === panel)}
          onClick={e => { updateShell({ type: 'activate', panel }); chosenByClick(e, panel) }}><i class={'fas ' + icons[panel]} />{titles[panel]}</Button>)}</div>
      <Button size="bare" class="ws-icon" aria-haspopup="menu" aria-expanded={menu === slot} aria-label={slot + ' panel menu'} onClick={e => { opener.current = e.currentTarget; setMenu(menu === slot ? null : slot) }}><i class="fas fa-ellipsis" /></Button>
      {menu === slot && <WorkspaceMenu class="ws-dock-menu" label={slot + ' panel menu'} opener={opener.current} close={() => setMenu(null)}>
        {state.panels[slot].map(panel => <div key={panel}><strong>{titles[panel]}</strong>{slots.filter(s => s !== slot).map(target =>
          <ActionItem icon={moveIcons[target]} onPick={() => { updateShell({ type: 'move', panel, slot: target }); setMenu(null) }}>Move to {target}</ActionItem>)}</div>)}
      </WorkspaceMenu>}
    </div>)}
    {(['chat', 'console', 'agents'] as Panel[]).map(panel => {
      const slot = panelSlot(panel)
      return <section key={panel} aria-label={titles[panel]} class={'ws-panel-content ws-content-' + slot} hidden={panelCovered(state, panel, single)}>{children[panel]}</section>
    })}
    {hasBottom && <ShellDivider size="mainRatio" />}
    {hasRight && <ShellDivider size="rightWidth" />}
    {dragging && slots.map(slot => <div class={'ws-drop-target ws-drop-' + slot}
      onDragOver={e => { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'move' }}
      onDrop={e => { e.preventDefault(); e.stopPropagation(); updateShell({ type: 'move', panel: dragging, slot }); setDragging(null) }}>Move to {slot}</div>)}
  </div>
}
