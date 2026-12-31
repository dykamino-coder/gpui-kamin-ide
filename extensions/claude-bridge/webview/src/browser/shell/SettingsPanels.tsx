import { Button } from '../../components/ui/Button'
import { Strip } from '../../components/ui/Strip'
import { SECTIONS } from '../../components/customize/sections'
import { activeCustomizePanel, sidebarMode } from '../../signals/ui'

export { CustomizeContentPanel as Content } from '../../components/customize/CustomizeContentPanel'

export function Navigation({ close }: { close: () => void }) {
  return <aside class="ws-settings-nav">
    <Strip items=".ws-settings-nav > button" />
    <Button size="bare" onClick={() => { sidebarMode.value = 'sessions'; activeCustomizePanel.value = null }}><i class="fas fa-arrow-left" />Sessions</Button>
    {SECTIONS.map(section => <Button size="bare" id={'sidebar-' + section.panel + '-item'}
      class={activeCustomizePanel.value === section.panel ? 'selected' : ''}
      onClick={() => { activeCustomizePanel.value = section.panel; close() }}>
      <i class={section.icon} />{section.label}
    </Button>)}
  </aside>
}
