import { signal } from '@preact/signals'

/** Native display preference, separate from the currently paged transcript. */
export const thinkingExpandedByTab = signal(new Map<string, boolean>())

export function setThinkingExpanded(tabId: string, expanded: boolean): void {
  if (thinkingExpandedByTab.value.get(tabId) === expanded) return
  thinkingExpandedByTab.value = new Map(thinkingExpandedByTab.value).set(tabId, expanded)
}

export function clearThinkingExpanded(tabId: string): void {
  const next = new Map(thinkingExpandedByTab.value)
  next.delete(tabId)
  thinkingExpandedByTab.value = next
}
