// What the person types before the stored draft of the chat has arrived. The input
// takes it at once: it goes behind the stored text, as if typed a moment later.
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const early = new Map<string, string>()

export const earlyText = (tabId: string): string => early.get(tabId) ?? ''

export function noteEarly(tabId: string, text: string): void {
  if (text) early.set(tabId, text)
  else early.delete(tabId)
}

/** The chat whose word is being composed in the input, and what waits for its end:
 *  a change of the input would break the word off. */
let composed: { tabId: string; next?: () => void } | undefined

export function hasUnfinishedText(): boolean {
  return !!composed || early.size > 0
}

export function composing(tabId: string, now: boolean): void {
  if (now) { composed = { tabId }; return }
  if (composed?.tabId !== tabId) return
  const { next } = composed
  composed = undefined
  next?.()
}

/** Runs `next` now, or when the word is there; then only the latest one. */
export function afterWord(tabId: string, next: () => void): void {
  if (composed?.tabId === tabId) composed.next = next
  else next()
}

/** The stored draft with it, once. Undefined: nothing was typed. */
export function withEarly(tabId: string, stored: WorkspaceDraft): WorkspaceDraft | undefined {
  const text = early.get(tabId)
  if (!early.delete(tabId)) return undefined
  return { text: stored.text + text, attachments: stored.attachments }
}