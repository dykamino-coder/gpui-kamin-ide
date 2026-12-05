import { useState } from 'preact/hooks'
import type { NavigationPanel as Panel } from '../../../shared/navigation'
import { useBridge } from '../../hooks/useBridge'
import { activeTabId } from '../../signals/tabs'
import { restoreOwnedDraft } from '../../lib/draft-owner'
import { sendMessageToTab } from '../../lib/send-message'
import { Button } from '../ui/Button'

export function NavigationPanel({ panel }: { panel: Panel }) {
  const bridge = useBridge()
  const [restoring, setRestoring] = useState(false)
  const [notice, setNotice] = useState('')
  const send = (command: string) => {
    const tabId = activeTabId.peek()
    if (tabId) sendMessageToTab(bridge, tabId, command)
  }
  const restore = async () => {
    const tabId = activeTabId.peek()
    const offer = panel.restore
    if (!tabId || !offer || restoring) return
    setRestoring(true)
    try {
      if (await restoreOwnedDraft(tabId, offer.draft, offer.requestId)) {
        sendMessageToTab(bridge, tabId, offer.acknowledge)
        setNotice('Original text and attachments restored. Edit them before sending.')
        return
      }
      setNotice('The draft changed or is not empty. Keep it, or clear it before restoring the original.')
    } catch {
      setNotice('The draft could not be saved. Reconnect and try restoring it again.')
    }
    setRestoring(false)
  }
  return <div>
    <div style="white-space:pre-wrap;overflow-wrap:anywhere">{panel.detail}</div>
    {panel.choices?.map(choice => <Button key={choice.command} onClick={() => send(choice.command)}>{choice.label}</Button>)}
    {panel.restore && <Button disabled={restoring} onClick={() => { void restore() }}>Restore original text and attachments</Button>}
    {notice && <div role="status">{notice}</div>}
  </div>
}
