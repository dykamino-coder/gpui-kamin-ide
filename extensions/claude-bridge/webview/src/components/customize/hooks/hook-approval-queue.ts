// The plugins whose hooks wait for the user's approval. A waiting hook never
// runs (host sync filterApprovedHooks), so it must never be silently absent:
// the chat page opens the review for every waiting plugin, one after another,
// and names them once in a toast; the Compatibility view marks their hooks
// and asks for one plugin's review by name. Nothing of this goes to the model.
import { signal } from '@preact/signals'
import { useEffect, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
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

/** At the session's start: one notice naming every plugin whose hooks wait. */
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

  useEffect(() => {
    if (requestedOnly) return
    const enqueue = (data: PendingApproval) => {
      setQueue(current => [...current.filter(item => item.pluginId !== data.pluginId), data])
    }
    const off = bridge.onPluginHooksAwaitingApproval(enqueue)
    void bridge.hooksListPendingPluginApprovals().then((items) => {
      announceWaitingHooks(items)
      setQueue(current => {
        const refreshed = new Set(items.map(item => item.pluginId))
        return [...current.filter(item => !refreshed.has(item.pluginId)), ...items]
      })
    }).catch(() => { /* keep runtime event fallback */ })
    return () => { try { off?.() } catch { /* ignore */ } }
  }, [])

  // Reviewed here or in another page: the review leaves this queue too. A
  // declaration that changed meanwhile waits again and stays.
  useEffect(() => bridge.onPluginHooksReviewed((pluginId) => {
    void bridge.hooksListPendingPluginApprovals().then((items) => {
      if (items.some(item => item.pluginId === pluginId)) return
      setQueue(current => current.filter(item => item.pluginId !== pluginId))
    }).catch(() => { /* the review stays open; saving it again is harmless */ })
  }), [])

  // The asked-for plugin goes first; the others keep their turn.
  useEffect(() => requestedHookApproval.subscribe((request) => {
    if (!request) return
    requestedHookApproval.value = null
    void bridge.hooksListPendingPluginApprovals().then((items) => {
      const wanted = items.find(item => item.pluginId === request.pluginId)
      if (wanted) setQueue(current => [wanted, ...current.filter(item => item.pluginId !== wanted.pluginId)])
    }).catch(() => { /* the view's Reload shows the current state */ })
  }), [])

  return [queue, setQueue] as const
}
