import { useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { NavigationPanel as Panel } from '@kamin/bridge-submissions/navigation'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId } from '../../signals/tabs'
import { restoreOwnedDraft } from '../../lib/draft-owner'
import { sendMessageToTab } from '../../lib/send-message'
import { claimNavigationDraft } from '../../lib/navigation-grant'
import { Button } from '../ui/Button'
import { errorText, ownErrors } from '../../lib/own-errors'

export function NavigationPanel({ panel }: { panel: Panel }) {
  const bridge = useBridge()
  const [restoring, setRestoring] = useState(false)
  const [notice, setNotice] = useState('')
  const tabId = activeTabId.value
  const group = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!tabId || activeTabId.peek() !== tabId || !(panel.choices?.length || panel.cancel)) return
    const root = group.current
    root?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    return () => {
      if (
        activeTabId.peek() === tabId &&
        (!document.activeElement || document.activeElement === document.body || root?.contains(document.activeElement))
      )
        document.getElementById('prompt-input')?.focus()
    }
  }, [tabId, panel.id, panel.choices?.[0]?.command, panel.cancel])
  const send = (command: string) => {
    if (tabId && activeTabId.peek() === tabId) sendMessageToTab(bridge, tabId, command)
  }
  const restore = async () => {
    const offer = panel.restore
    if (!tabId || activeTabId.peek() !== tabId || !offer || restoring) return
    setRestoring(true)
    try {
      const grant = await claimNavigationDraft(ownErrors(bridge), tabId, offer.requestId)
      if (!grant || grant.requestId !== offer.requestId) {
        setNotice('This restoration offer expired or belongs to another window.')
        setRestoring(false)
        return
      }
      if (await restoreOwnedDraft(tabId, grant.draft, grant.requestId)) {
        sendMessageToTab(bridge, tabId, offer.acknowledge)
        setNotice('Original text and attachments restored. Edit them before sending.')
        return
      }
      setNotice('The draft changed or is not empty. Keep it, or clear it before restoring the original.')
    } catch (error) {
      setNotice(`The original could not be restored: ${errorText(error)}`)
    }
    setRestoring(false)
  }
  return (
    <div
      ref={group}
      role="group"
      aria-label={panel.title}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && panel.cancel) {
          event.preventDefault()
          event.stopPropagation()
          send(panel.cancel)
        } else if ((event.key === 'Enter' || event.key === ' ') && event.target instanceof HTMLButtonElement) {
          // Let the button activate once, without reaching chat shortcuts.
          event.stopPropagation()
        } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
          const index = buttons.indexOf(event.target as HTMLButtonElement)
          if (index < 0) return
          event.preventDefault()
          buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus()
        }
      }}
    >
      <div style="white-space:pre-wrap;overflow-wrap:anywhere">{panel.detail}</div>
      {panel.choices?.map((choice) => (
        <Button key={choice.command} onClick={() => send(choice.command)}>
          {choice.label}
        </Button>
      ))}
      {panel.cancel && <Button onClick={() => send(panel.cancel!)}>Cancel return</Button>}
      {panel.restore && (
        <Button
          disabled={restoring}
          onClick={() => {
            void restore()
          }}
        >
          Restore original text and attachments
        </Button>
      )}
      {notice && <div role="status">{notice}</div>}
    </div>
  )
}
