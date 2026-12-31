import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'
import { listenForChatReturn } from '../../lib/chat-focus'
import { activeTabId, tabs } from '../../signals/tabs'
import { hostConsoles, warmTerminalTabs } from '../../signals/terminal-cold'
import { TerminalContainer } from './TerminalContainer'
import { ConsoleHistory } from './ConsoleHistory'
import { ConsolePrompt } from './ConsolePrompt'
import { useConsoleSession, useConsoleShown } from './console-session'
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
  const shown = useConsoleShown(visible)
  const tab = allTabs.find(t => t.id === currentTabId)
  const { live, reason, log } = useConsoleSession(tab, shown)
  // A live xterm only for the shown tab and the last ones shown; the other
  // tabs' output waits as text until their console is shown (terminal-cold).
  const warm = new Set(warmTerminalTabs(currentTabId, allTabs.map(tab => tab.id)))
  useEffect(() => hostConsoles(), [])
  useEffect(listenForChatReturn, [])

  return (
    <div class={[styles.panel, visible && styles.visible].filter(Boolean).join(' ')}>
      <div class={styles.screen}>
      {shown && currentTabId && !live && <ConsoleHistory key={currentTabId} tabId={currentTabId} standalone reason={reason} />}
      {allTabs.filter(tab => warm.has(tab.id) && (tab.id !== currentTabId || live)).map(tab => (
        <TerminalContainer
          key={tab.id}
          tabId={tab.id}
          active={shown && tab.id === currentTabId}
          fill={fill}
        />
      ))}
      </div>
      <ConsolePrompt tabId={log ? currentTabId : null} blocked={!!reason || !shown} />
    </div>
  )
}
