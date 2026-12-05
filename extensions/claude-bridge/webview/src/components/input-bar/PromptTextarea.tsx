import type { JSX, RefObject } from 'preact'
import { useRef, useEffect } from 'preact/hooks'
import { tabPromptReady, tabPromptVisible, mcpLoading } from '../../signals/connection'
import { activeTabId, tabs } from '../../signals/tabs'
import type { ConnectionRefusal } from '../../../shared/types'

interface PromptTextareaProps {
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  onInput: (value: string) => void
  onKeyDown: (e: KeyboardEvent) => void
  onPaste: (e: ClipboardEvent) => void
  /** The running turn accepts a clarification (Alt+M) besides a queued message. */
  canSteer?: boolean
}

// The busy hint lives in the placeholder: a separate row under the controls
// appeared and vanished with every turn and made the whole input jump.
export const QUEUE_PLACEHOLDER = 'Type to queue message... (will send when ready)'
export const STEER_PLACEHOLDER = 'Enter: queue the next turn · Alt+M: clarify the current turn'

export function getPlaceholder(mcp: boolean, connStatus: string, promptReady: boolean, refusal?: ConnectionRefusal): string {
  // A refused tab keeps retrying; say why instead of a bare "Connecting" (BR-05B).
  if (refusal === 'session-limit' && connStatus !== 'connected') {
    return 'Session limit reached. You can draft a message while waiting.'
  }
  if (mcp) return 'Loading MCP tools...'
  if (connStatus === 'disconnected' || connStatus === 'error') return 'Disconnected — waiting for bridge...'
  if (connStatus === 'connecting') return 'Connecting to bridge...'
  if (!promptReady) return 'Claude is working...'
  return 'Type your message... (Enter to send, Shift+Enter for new line)'
}

export function PromptTextarea({ textareaRef: externalRef, onInput, onKeyDown, onPaste, canSteer = false }: PromptTextareaProps): JSX.Element {
  const internalRef = useRef<HTMLTextAreaElement>(null)
  const ref = externalRef ?? internalRef

  const mcp = mcpLoading.value
  const tabId = activeTabId.value
  const isPromptReady = tabId ? (tabPromptReady.value.get(tabId) ?? false) : false
  const tab = tabs.value.find(t => t.id === tabId)
  const connStatus = tab?.status ?? 'disconnected'
  const isDisconnected = connStatus === 'disconnected' || connStatus === 'error' || connStatus === 'connecting'
  // During ordinary reconnects the user can
  // keep typing; only sending is blocked (InputBar). A disabled textarea also
  // dropped focus and swallowed keystrokes during a short reconnect.
  const isBusy = !isDisconnected && (!isPromptReady || mcp)

  const resumeNotFound = tab?.resumeNotFound === true
  const placeholder = resumeNotFound
    ? 'Choose Retry or Start new conversation to continue.'
    : canSteer
    ? STEER_PLACEHOLDER
    : isBusy
    ? QUEUE_PLACEHOLDER
    : getPlaceholder(mcp, connStatus, isPromptReady, tab?.refusal)

  function handleInput(): void {
    const el = ref.current
    if (!el) return
    // rAF batches the read+write so we don't thrash layout. Cap the height
    // at 50% of the viewport (down from the old hard-coded 240px) — pasting
    // a whole file should grow the textarea until half the screen is full
    // rather than getting stuck at ~8 lines with a tiny scrollbar. 180px
    // floor keeps the collapsed/empty state from snapping when the user
    // deletes content.
    requestAnimationFrame(() => {
      const max = Math.max(180, Math.floor(window.innerHeight * 0.5))
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, max) + 'px'
    })
    onInput(el.value)
  }

  return (
    <textarea
      ref={ref}
      id="prompt-input"
      placeholder={placeholder}
      disabled={resumeNotFound}
      title={resumeNotFound ? placeholder : undefined}
      rows={1}
      onInput={handleInput}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  )
}
