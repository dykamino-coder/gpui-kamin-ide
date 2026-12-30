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

  // Keep the floating control above the compositor strip even when the fade pauses.
  const inset = chatShown && window.__kaminFeedEdges ? 'max(var(--space-2), min(32px, 3.5vh))' : 'var(--space-2)'
  return (
    <div style={`position:absolute;left:0;right:0;bottom:${inset};display:flex;justify-content:center;pointer-events:none;z-index:10`}>
      <Button variant="primary" size="compact" icon="fa-arrow-down"
        onClick={scrollAll}
        style="pointer-events:auto;box-shadow:var(--shadow-mini);border-radius:999px"
      >
        Scroll down
      </Button>
    </div>
  )
}
