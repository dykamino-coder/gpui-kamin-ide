// The plugins and projects whose hooks wait for the user's approval. A waiting hook never
// runs (host sync filterApprovedHooks), so it must never be silently absent:
// the chat page opens the review for every waiting plugin, one after another, or
// names them once in a notice while it is not on screen; the Compatibility view marks their hooks
// and asks for one plugin's review by name. Nothing of this goes to the model.
import { reviewKey } from '@kamin/bridge-contracts/program-question'
import { signal } from '@preact/signals'
import { useEffect, useRef, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { onePageAsks, useOneAsks } from '../../../lib/one-asks'
import { ownErrors } from '../../../lib/own-errors'
import { showToast } from '../../../signals/toasts'
import type { ApprovalHandler } from './hook-approval-display'

export interface PendingApproval {
  pluginId: string
  hooks: Array<{ event: string; matcher?: string; handler: ApprovalHandler; hash: string; installation?: string; engines?: string[] }>
  approvedHashes?: string[]
  /** Put off in another page. */
  later?: boolean
}

const PROJECT = 'project:'

/** The owner name of a project's hooks (host project-hooks.ts). */
export const projectHookOwner = (folder: string): string => PROJECT + folder

/** How a review names its owner: a plugin by its id, a project by its folder. */
export function hookOwner(pluginId: string): { project: boolean; name: string; folder?: string } {
  if (!pluginId.startsWith(PROJECT)) return { project: false, name: pluginId }
  const folder = pluginId.slice(PROJECT.length)
  return { project: true, name: folder.split(/[\\/]/).filter(Boolean).pop() ?? folder, folder }
}

/** An owner whose hook review the user asked to open (Compatibility view's Approve, the Hooks page). */
export const requestedHookApproval = signal<{ pluginId: string } | null>(null)

export function requestHookApproval(pluginId: string): void {
  requestedHookApproval.value = { pluginId }
}

/** The hooks of a pending plugin that still wait: not among those already approved. */
export function waitingHooks(pending: PendingApproval | undefined): PendingApproval['hooks'] {
  const approved = new Set(pending?.approvedHashes ?? [])
  return (pending?.hooks ?? []).filter(hook => !approved.has(hook.hash))
}

export const versionOf = (item: PendingApproval) => ({
  hooks: item.hooks.map(hook => hook.hash), approved: item.approvedHashes ?? [],
})
export const hookSet = (item: PendingApproval): string => reviewKey(versionOf(item))

let announced = false

/** When the session starts with the chat not on screen: one notice naming every plugin whose hooks wait. */
export function announceWaitingHooks(items: PendingApproval[]): void {
  const plugins = items.filter(item => waitingHooks(item).length > 0).map(item => hookOwner(item.pluginId).name)
  if (announced || plugins.length === 0) return
  announced = true
  showToast({
    type: 'info',
    title: 'Hooks wait for your approval',
    message: `${plugins.join(', ')}: ${plugins.length === 1 ? 'its hooks do' : 'their hooks do'} not run until you allow them.`,
    duration: 12_000,
  })
}

/** The review queue. `requestedOnly`: a page that opens a review only when asked (Customize). */
export function useHookApprovalQueue(requestedOnly = false, initial?: PendingApproval) {
  const bridge = useBridge()
  const [queue, setQueue] = useState<PendingApproval[]>(initial ? [initial] : [])
  /** Asked for since the last read began: its list may not have them yet. */
  const arrived = useRef(new Set<string>())
  /** Opened by name: stays although nothing of it waits. */
  const asked = useRef(new Set<string>(initial ? [initial.pluginId] : []))
  /** Put off by the person, until the page starts anew or the hooks are others. */
  const later = useRef(new Map<string, string>())
  const putOff = (item: PendingApproval) => item.later || later.current.get(item.pluginId) === hookSet(item)

  /** Shows what waits on the host now: a review saved elsewhere leaves, one that
   *  changed is shown as it is now, new ones follow. Only the last read counts. */
  const { known, reread } = useOneAsks(!initial && (requestedOnly || onePageAsks()), async (latest) => {
    if (initial) return // a program page only displays the version it was given
    arrived.current.clear()
    const items = await bridge.hooksListPendingPluginApprovals()
    if (!latest()) return
    // A page on screen opens the review itself; the notice is for one that is not.
    if (!requestedOnly && document.hidden) announceWaitingHooks(items)
    setQueue((current) => {
      const kept = current.flatMap((item) => {
        const now = items.find(({ pluginId }) => pluginId === item.pluginId)
        if (now && putOff(now) && !asked.current.has(item.pluginId)) return []
        return now ? [now] : arrived.current.has(item.pluginId) || asked.current.has(item.pluginId) ? [item] : []
      })
      const added = requestedOnly ? [] : items.filter(item => !putOff(item) && !current.some(({ pluginId }) => pluginId === item.pluginId))
      return [...kept, ...added]
    })
  })

  useEffect(() => {
    if (initial) return
    // A failed read keeps the queue; the host refuses a save of an outdated review.
    const refresh = () => { void reread().catch(() => {}) }
    const stops = [bridge.onPluginHooksReviewed((pluginId) => { asked.current.delete(pluginId); refresh() })]
    if (!requestedOnly) {
      stops.push(bridge.onPluginHooksAwaitingApproval((data) => {
        if (putOff(data)) return
        arrived.current.add(data.pluginId)
        setQueue(current => [...current.filter(item => item.pluginId !== data.pluginId), data])
      }))
    }
    return () => { for (const stop of stops) stop?.() }
  }, [])

  // The asked-for plugin goes first; the others keep their turn.
  useEffect(() => requestedHookApproval.subscribe((request) => {
    if (!request) return
    requestedHookApproval.value = null
    void bridge.hooksListPendingPluginApprovals(request.pluginId).then(([wanted]) => {
      if (!wanted) return
      asked.current.add(wanted.pluginId)
      setQueue(current => [wanted, ...current.filter(item => item.pluginId !== wanted.pluginId)])
    }).catch(() => { /* the view's Reload shows the current state */ })
  }), [])

  function decideLater(item: PendingApproval) {
    later.current.set(item.pluginId, hookSet(item))
    asked.current.delete(item.pluginId)
    setQueue(current => current.filter(({ pluginId }) => pluginId !== item.pluginId))
    // Not kept by the host: another page asks once more.
    return ownErrors(bridge).hooksPutOffReview(item.pluginId, versionOf(item).hooks, item.approvedHashes).catch(() => {})
  }

  return { queue, setQueue, reread, known, decideLater }
}
