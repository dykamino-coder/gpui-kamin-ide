import type { JSX, RefObject } from 'preact'
import { useRef, useEffect, useState } from 'preact/hooks'
import { tabPromptReady, mcpLoading } from '../../signals/connection'
import { tabHibernation } from '../../signals/ui'
import { activeEngineRefusal } from '../../signals/engine-refusal'
import { turnBusy } from '../../lib/turn-busy'
import { activeTabId, tabs } from '../../signals/tabs'
import type { ConnectionRefusal } from '@kamin/bridge-contracts/types'
import { ScrollDownPill } from './ScrollDownPill'

interface PromptTextareaProps {
  textareaRef?: RefObject<HTMLTextAreaElement | null>
  onInput: (value: string, restored: boolean) => void
  onKeyDown: (e: KeyboardEvent) => void
  onPaste: (e: ClipboardEvent) => void
}

export function getPlaceholder(
  mcp: boolean,
  connStatus: string,
  promptReady: boolean,
  refusal?: ConnectionRefusal,
): string {
  // A refused tab keeps retrying; say why instead of a bare "Connecting" (BR-05B).
  if (refusal === 'session-limit' && connStatus !== 'connected') {
    return 'Session limit reached. You can draft a message while waiting.'
  }
  if (mcp) return 'Loading MCP tools...'
  if (connStatus === 'disconnected' || connStatus === 'error') return 'Disconnected. Reconnect the chat to send.'
  if (connStatus === 'connecting') return 'Connecting to bridge...'
  if (!promptReady) return 'Claude is working...'
  return 'Type your message... (Enter to send, Shift+Enter for new line)'
}

export function ComposerPrompt(props: PromptTextareaProps): JSX.Element {
  return (
    <div class="composer-prompt">
      <PromptTextarea {...props} />
      <ScrollDownPill />
    </div>
  )
}

export function PromptTextarea({
  textareaRef: externalRef,
  onInput,
  onKeyDown,
  onPaste,
}: PromptTextareaProps): JSX.Element {
  const internalRef = useRef<HTMLTextAreaElement>(null)
  const ref = externalRef ?? internalRef

  const mcp = mcpLoading.value === true
  const tabId = activeTabId.value
  const isPromptReady = tabId ? (tabPromptReady.value.get(tabId) ?? false) : false
  const tab = tabs.value.find((t) => t.id === tabId)
  const connStatus = tab?.status ?? 'disconnected'
  const isDisconnected = connStatus === 'disconnected' || connStatus === 'error' || connStatus === 'connecting'
  // During ordinary reconnects the user can
  // keep typing; only sending is blocked (InputBar). A disabled textarea also
  // dropped focus and swallowed keystrokes during a short reconnect.
  const isBusy = turnBusy(tabId) || (!isDisconnected && mcp)

  const resumeNotFound = tab?.resumeNotFound === true
  const paused = activeEngineRefusal.value !== null
  const manual = tab?.manuallyDisconnected
  const asleep = tab?.dormant || (tabId && connStatus === 'connected' && tabHibernation.value.get(tabId) === 'asleep')
  const placeholder = paused ? 'Chat paused. You can still draft a message.' : resumeNotFound
    ? ''
    : manual ? 'Disconnected. Send a message or reconnect to continue.'
    : asleep ? 'Type your message... (Enter to send, Shift+Enter for new line)'
    : isBusy ? 'Type to queue message... (will send when ready)'
    : getPlaceholder(mcp, connStatus, isPromptReady, tab?.refusal)

  // The chat may occupy a narrow dock inside a wide window.
  const [size, setSize] = useState<'tiny' | 'compact' | 'wide'>('wide')
  useEffect(() => {
    const field = ref.current
    if (!field || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize(entry.contentRect.width < 160 ? 'tiny' : entry.contentRect.width < 430 ? 'compact' : 'wide')
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [ref])
  const tiny = size === 'tiny'
  const hint = paused && size !== 'wide' ? (tiny ? 'Draft…' : 'Chat paused. Draft a message…')
    : size === 'wide' || resumeNotFound ? placeholder
    : manual ? (tiny ? 'Send to reconnect' : 'Disconnected. Send to reconnect…')
    : asleep ? (tiny ? 'Message…' : 'Type your message…')
    : isBusy ? (tiny ? 'Queue…' : 'Queue a message…')
    : tab?.refusal === 'session-limit' && connStatus !== 'connected' ? (tiny ? 'Session limit' : 'Session limit reached')
    : isDisconnected ? (connStatus === 'connecting' ? 'Connecting…' : 'Disconnected…')
    : tiny ? (isPromptReady ? 'Message…' : 'Working…')
    : isPromptReady ? 'Type your message…' : placeholder

  function handleInput(event: Event): void {
    const el = ref.current
    if (!el) return
    // rAF batches the read+write so we don't thrash layout. Cap the height
    // at 50% of the viewport (down from the old hard-coded 240px) — pasting
    // a whole file should grow the textarea until half the screen is full
    // rather than getting stuck at ~8 lines with a tiny scrollbar. 180px
    // floor keeps the collapsed/empty state from snapping when the user
    // deletes content.
    const fit = (): void => {
      const max = Math.max(180, Math.floor(window.innerHeight * 0.5))
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, max) + 'px'
    }
    // Another chat's draft has its height in the very frame that shows it.
    const restored = 'draftRestore' in event
    if (restored) fit()
    else requestAnimationFrame(fit)
    onInput(el.value, restored)
  }

  return (
    <textarea
      ref={ref}
      id="prompt-input"
      placeholder={hint}
      title={hint === placeholder ? undefined : placeholder}
      disabled={resumeNotFound}
      aria-label="Message"
      aria-describedby={resumeNotFound ? 'conversation-not-found' : undefined}
      rows={1}
      onInput={handleInput}
      onKeyDown={onKeyDown}
      onPaste={onPaste}
    />
  )
}
