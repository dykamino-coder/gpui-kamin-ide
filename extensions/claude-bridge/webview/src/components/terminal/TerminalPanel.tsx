import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'
import { activeTabId, tabs } from '../../signals/tabs'
import { hostConsoles, warmTerminalTabs } from '../../signals/terminal-cold'
import { TerminalContainer } from './TerminalContainer'
import styles from './TerminalPanel.module.css'

// In both hosts the surrounding dock owns resizing, including keyboard access.
interface TerminalPanelProps {
  visible: boolean
  showResizeHandle?: false
  fill: true
}

export function TerminalPanel({ visible, fill }: TerminalPanelProps): JSX.Element {
  const currentTabId = activeTabId.value
  const allTabs = tabs.value
  // A live xterm only for the shown tab and the last ones shown; the other
  // tabs' output waits as text until their console is shown (terminal-cold).
  const warm = new Set(warmTerminalTabs(currentTabId, allTabs.map(tab => tab.id)))
  useEffect(() => hostConsoles(), [])

  return (
    <div class={[styles.panel, visible && styles.visible].filter(Boolean).join(' ')}>
      {allTabs.filter(tab => warm.has(tab.id)).map(tab => (
        <TerminalContainer
          key={tab.id}
          tabId={tab.id}
          active={tab.id === currentTabId}
          fill={fill}
        />
      ))}
    </div>
  )
}
