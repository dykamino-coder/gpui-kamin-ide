import type { JSX } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import { submissions } from '../../signals/submissions'
import { activeTabId } from '../../signals/tabs'
import styles from './SubmissionBadge.module.css'

/** States in which the CLI does not have the message yet: its bubble is dimmed
 *  (SubmissionBadge.module.css lists the same states). */
export const UNDELIVERED_STATES = ['queued', 'sending', 'native', 'uncertain'] as const
const waitingStates: readonly string[] = [...UNDELIVERED_STATES, 'fallback']
const CLEAR_MS = 2000

/** Says "delivered" to a screen reader. A message's status caption disappears
 *  when the CLI has the message and its bubble stops being dimmed; both are
 *  silent, so the change is announced here, once per message. */
export function DeliveryAnnouncer(): JSX.Element {
  const tabId = activeTabId.value
  const items = tabId ? submissions.value.get(tabId) : undefined
  const waiting = useRef<{ tab: string | null; ids: Set<string> }>({ tab: null, ids: new Set() })
  const [text, setText] = useState('')
  useEffect(() => {
    const seen = waiting.current
    // Another chat's messages are not this chat's deliveries.
    if (seen.tab !== tabId) waiting.current = { tab: tabId, ids: new Set() }
    const ids = waiting.current.ids
    let delivered = 0
    for (const item of items ?? []) {
      if (waitingStates.includes(item.state ?? '')) ids.add(item.id)
      else if (ids.delete(item.id) && item.state === 'read') delivered += 1
    }
    if (!delivered) return
    setText(delivered === 1 ? 'Message delivered to the CLI.' : `${delivered} messages delivered to the CLI.`)
  }, [tabId, items])
  useEffect(() => {
    if (!text) return
    // The same words must be announced again for the next message.
    const timer = window.setTimeout(() => setText(''), CLEAR_MS)
    return () => window.clearTimeout(timer)
  }, [text])
  return (
    <div class={styles.announcer} aria-live="polite" data-delivery-announcer>
      {text}
    </div>
  )
}
