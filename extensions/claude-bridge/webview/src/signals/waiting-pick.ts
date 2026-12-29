// A model or effort picked while the agent answers: the server changes it when
// the answer ends. Until it says so, the selector shows what was picked.
import { effect, signal } from '@preact/signals'
import { tabs } from './tabs'
import { tabActivity } from './ui'

export interface WaitingPick { model?: string; effort?: string }

/** tabId → what was picked and is not in force yet. */
export const waitingPickByTab = signal<ReadonlyMap<string, WaitingPick>>(new Map())

/** Another model starts with its own effort, as on the server. */
export function pickWaits(tabId: string, pick: WaitingPick): void {
  const before = pick.model === undefined ? waitingPickByTab.peek().get(tabId) : undefined
  waitingPickByTab.value = new Map(waitingPickByTab.peek()).set(tabId, { ...before, ...pick })
}

/** The server changed it or refused, or the tab closed. */
export function pickSettled(tabId: string): void {
  if (!waitingPickByTab.peek().has(tabId)) return
  const next = new Map(waitingPickByTab.peek())
  next.delete(tabId)
  waitingPickByTab.value = next
}

/** The words beside the model's name. The level of a model the chat does not run yet is not known. */
export function waitingLabel(pick: WaitingPick | undefined, tabId: string | null, effort: string | null): string | null {
  if (!pick) return effort
  const level = pick.model && !pick.effort ? null : effort
  const later = tabId && tabActivity.value.get(tabId)?.isWorking ? 'after this answer' : null
  return [level, later].filter(Boolean).join(' · ') || null
}

// A lost connection takes the pick with it: the chat goes on with what it had.
effect(() => {
  const waiting = waitingPickByTab.value
  if (!waiting.size) return
  for (const tab of tabs.value) {
    const pick = waiting.get(tab.id)
    if (!pick) continue
    const inForce = (pick.model ?? tab.model) === tab.model && (pick.effort ?? tab.effort) === tab.effort
    if (inForce || tab.status !== 'connected') pickSettled(tab.id)
  }
})
