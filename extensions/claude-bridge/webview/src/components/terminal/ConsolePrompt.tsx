import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../hooks/useBridge'
import { sendMessageToTab } from '../../lib/send-message'
import { activeTabId, tabs } from '../../signals/tabs'
import { SendButton } from '../input-bar/SendButton'
import { TextArea } from '../ui/Field'
import { takeConsoleKeys } from './ConsoleKeys'
import styles from './TerminalPanel.module.css'

/** The dock can stand beside Chat. Its own short reply must not overwrite
 * the chat draft or silently send the attachments in that other field. */
export function ConsolePrompt({ tabId, blocked }: { tabId: string | null; blocked: boolean }) {
  const bridge = useBridge()
  const drafts = useRef(new Map<string, string>())
  const [, refresh] = useState(0)
  const [error, show] = useState<{ id: string; text: string }>()
  const line = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => takeConsoleKeys(() => line.current?.querySelector('textarea')?.focus()), [tabId])
  for (const id of drafts.current.keys()) if (!tabs.value.some(t => t.id === id)) drafts.current.delete(id)
  if (!tabId) return null
  const value = drafts.current.get(tabId) ?? ''
  const update = (text: string) => {
    drafts.current.set(tabId, text)
    show(undefined)
    refresh(n => n + 1)
  }
  const send = () => {
    const text = drafts.current.get(tabId)
    if (blocked || !text?.trim() || activeTabId.peek() !== tabId) return
    try {
      sendMessageToTab(bridge, tabId, text)
      update('')
    } catch (e) {
      show({ id: tabId, text: e instanceof Error ? e.message : 'Could not send. Try again.' })
    }
  }
  return <>
    {error?.id === tabId && <div role="alert">{error.text}</div>}
    <div ref={line} class={styles.prompt} data-chat-console="">
      <TextArea key={tabId} value={value} rows={2} aria-label="Console message" placeholder="Type a message…"
        onInput={event => update(event.currentTarget.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return
          event.preventDefault()
          send()
        }} />
      <SendButton mode="send" queueCount={0} disabled={blocked || !value.trim()} onClick={send} />
    </div>
  </>
}
