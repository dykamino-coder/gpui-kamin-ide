// What the person types before the stored draft of the chat has arrived. The input
// takes it at once: it goes behind the stored text, as if typed a moment later.
import type { WorkspaceDraft } from '@kamin/bridge-contracts/workspace-draft'

const early = new Map<string, string>()

export interface EarlyStore {
  read(id: string): string | undefined
  write(id: string, text: string): void
}
let store: EarlyStore | undefined
export function keepEarlyIn(storage: EarlyStore): void { store = storage }

export function earlyText(tabId: string): string {
  const text = early.get(tabId) ?? store?.read(tabId) ?? ''
  if (text) early.set(tabId, text)
  return text
}

// Unmounting the last listener is not an instruction to erase a draft.
export function forgetEarly(tabId: string): void { early.delete(tabId) }

export function noteEarly(tabId: string, text: string): void {
  store?.write(tabId, text)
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
function afterWord(tabId: string, next: () => void): void {
  if (composed?.tabId === tabId) composed.next = next
  else next()
}

/** The stored draft with it, once. Undefined: nothing was typed. */
function withEarly(tabId: string, stored: WorkspaceDraft): WorkspaceDraft | undefined {
  // A replacement may already have saved the words while this read waited.
  // Only a failed storage operation makes this page's own copy authoritative.
  const text = store?.read(tabId) ?? early.get(tabId)
  early.delete(tabId)
  if (!text) return undefined
  return { text: stored.text + text, attachments: stored.attachments }
}

/** One dispatch may carry several revisions before the first save can start.
 * Join to the last one unless the person already edited, sent or left it. */
export function receiveDraft(
  tabId: string,
  current: () => WorkspaceDraft | undefined,
  apply: (draft: WorkspaceDraft) => void,
  save: () => void,
) {
  let first = true
  let joining: WorkspaceDraft | undefined
  return (value: WorkspaceDraft) => afterWord(tabId, () => {
    const shown = current()
    if (!shown) return
    const typed = first || joining === shown ? withEarly(tabId, value) : undefined
    first = false
    joining = typed
    apply(typed ?? { text: value.text, attachments: value.attachments })
    if (typed) queueMicrotask(() => {
      if (joining !== typed || current() !== typed) return
      joining = undefined
      save()
    })
  })
}
