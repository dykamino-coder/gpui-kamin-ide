// The plugins whose hooks wait for the user's approval. A waiting hook never
// runs (host sync filterApprovedHooks), so it must never be silently absent:
// the chat page opens the review for every waiting plugin, one after another, or
// names them once in a notice while it is not on screen; the Compatibility view marks their hooks
// and asks for one plugin's review by name. Nothing of this goes to the model.
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { usePageRead } from '../../../lib/page-shown'
import { showToast } from '../../../signals/toasts'
import type { ApprovalHandler } from './hook-approval-display'

export interface PendingApproval {
  pluginId: string
  hooks: Array<{ event: string; matcher?: string; handler: ApprovalHandler; hash: string }>
  approvedHashes?: string[]
}

/** A plugin whose hook review the user asked to open (Compatibility view's Approve). */
export const requestedHookApproval = signal<{ pluginId: string } | null>(null)

export function requestHookApproval(pluginId: string): void {
  requestedHookApproval.value = { pluginId }
}

/** The hooks of a pending plugin that still wait: not among those already approved. */
export function waitingHooks(pending: PendingApproval | undefined): PendingApproval['hooks'] {
  const approved = new Set(pending?.approvedHashes ?? [])
  return (pending?.hooks ?? []).filter(hook => !approved.has(hook.hash))
}

let announced = false

/** When the session starts with the chat not on screen: one notice naming every plugin whose hooks wait. */
export function announceWaitingHooks(items: PendingApproval[]): void {
  const plugins = items.filter(item => waitingHooks(item).length > 0).map(item => item.pluginId)
  if (announced || plugins.length === 0) return
  announced = true
  showToast({
    type: 'info',
    title: plugins.length === 1 ? 'Plugin hooks wait for your approval' : `${plugins.length} plugins' hooks wait for your approval`,
    message: `${plugins.join(', ')}: ${plugins.length === 1 ? 'its hooks do' : 'their hooks do'} not run until you allow them.`,
    duration: 12_000,
  })
}

/** The review queue. `requestedOnly`: a page that opens a review only when asked (Customize). */
export function useHookApprovalQueue(requestedOnly = false) {
  const bridge = useBridge()
  const [queue, setQueue] = useState<PendingApproval[]>([])
  /** Asked for since the last read began: its list may not have them yet. */
  const arrived = useRef(new Set<string>())

  /** Shows what waits on the host now: a review saved elsewhere leaves, one that
   *  changed is shown as it is now, new ones follow. Only the last read counts. */
  const { known, reread } = usePageRead(async (latest) => {
    arrived.current.clear()
    const items = await bridge.hooksListPendingPluginApprovals()
    if (!latest()) return
    // A page on screen opens the review itself; the notice is for one that is not.
    if (!requestedOnly && document.hidden) announceWaitingHooks(items)
    setQueue((current) => {
      const kept = current.flatMap((item) => {
        const now = items.find(({ pluginId }) => pluginId === item.pluginId)
        return now ? [now] : arrived.current.has(item.pluginId) ? [item] : []
      })
      const added = requestedOnly ? [] : items.filter(item => !current.some(({ pluginId }) => pluginId === item.pluginId))
      return [...kept, ...added]
    })
  })

  useEffect(() => {
    // A failed read keeps the queue; the host refuses a save of an outdated review.
    const refresh = () => { void reread().catch(() => {}) }
    const stops = [bridge.onPluginHooksReviewed(refresh)]
    if (!requestedOnly) {
      stops.push(bridge.onPluginHooksAwaitingApproval((data) => {
        arrived.current.add(data.pluginId)
        setQueue(current => [...current.filter(item => item.pluginId !== data.pluginId), data])
      }))
      refresh()
    }
    return () => { for (const stop of stops) stop?.() }
  }, [])

  // The asked-for plugin goes first; the others keep their turn.
  useEffect(() => requestedHookApproval.subscribe((request) => {
    if (!request) return
    requestedHookApproval.value = null
    void bridge.hooksListPendingPluginApprovals().then((items) => {
      const wanted = items.find(item => item.pluginId === request.pluginId)
      if (wanted) setQueue(current => [wanted, ...current.filter(item => item.pluginId !== wanted.pluginId)])
    }).catch(() => { /* the view's Reload shows the current state */ })
  }), [])

  return [queue, setQueue, reread, known] as const
}
