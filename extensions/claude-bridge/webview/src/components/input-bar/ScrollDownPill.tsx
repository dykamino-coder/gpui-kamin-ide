import { Button } from '../ui/Button'
import type { JSX } from 'preact'
import { chatAtBottom, terminalAtBottom, jsonlVisible, viewerVisible } from '../../signals/ui'
import { activeTabId } from '../../signals/tabs'
import { terminalRegistry } from '../../signals/terminal-registry'

export function ScrollDownPill(): JSX.Element | null {
  const chatShown = jsonlVisible.value
  const termShown = viewerVisible.value
  // Re-read signals so Preact tracks them
  const chatAt = chatAtBottom.value
  const termAt = terminalAtBottom.value
  // Active terminal can be ahead of the signal (onScroll not fired yet after
  // tab switch) — peek the current buffer directly as a secondary check.
  let termReallyAt = termAt
  if (termShown) {
    const entry = terminalRegistry.get(activeTabId.value || '')
    if (entry) {
      const buf = entry.terminal.buffer.active
      termReallyAt = buf.viewportY >= buf.baseY
    }
  }
  const chatBehind = chatShown && !chatAt
  const termBehind = termShown && !termReallyAt
  if (!chatBehind && !termBehind) return null

  function scrollAll(): void {
    if (chatBehind) window.__scrollChatToBottom?.()
    if (termBehind) {
      const entry = terminalRegistry.get(activeTabId.value || '')
      entry?.terminal.scrollToBottom()
      terminalAtBottom.value = true
    }
  }

  return (
    <Button variant="secondary" size="icon" icon="fa-arrow-down"
      aria-label="Scroll down" data-tooltip="Scroll down"
      onClick={scrollAll} style="border-radius:50%;width:28px;height:28px"
    />
  )
}
