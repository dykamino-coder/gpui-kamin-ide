// Each browser page owns the typing beside a workspace conflict, and text the host could not save yet. sessionStorage survives a reload without making two pages share B.
// A page of KaminIDE is one of its kind, and the program may give it a new
// browser at any time: there the text stands in localStorage (`keepChoicesIn`).
import { tabs } from '../signals/tabs'
import type { EarlyStore } from '../lib/early-draft'
import { signal } from '@preact/signals'
import type { DraftEvents } from '@kamin/bridge-client/composer'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'

const prefix = 'bridge-draft-choice:' + encodeURIComponent(globalThis.location?.pathname ?? '') + ':'
let scope = prefix
let store = (): Storage => sessionStorage
export function keepChoicesIn(storage: () => Storage): void {
  store = storage
  // The panel and Zen can have different view paths for the same chat.
  scope = 'bridge-draft-choice:native:'
}

// A reopened chat can have a different tab id. Pin the address while this
// page owns it, including the last write after the tab has left the list.
const saved = new Map<string, string>()
function address(id: string): string {
  const existing = saved.get(id)
  if (existing) return existing
  const tab = tabs.peek().find(item => item.id === id)
  if (!tab?.account && !tab?.chatKey) return prefix + id
  return scope + JSON.stringify([tab.account, tab.chatKey ? 'chat' : 'tab', tab.chatKey ?? id])
}

// An acknowledgement of the initial read must not clear the suffix. After
// the first save, only its acknowledgement can retire the combined draft.
const pending = new Map<string, 'typing' | 'joined' | 'saving'>()

// Browser windows edit independently. Only a departing window hands its
// unread input to a future window. Never replace a draft already there.
function move(id: string, key: string, closing: boolean): void {
  if (scope !== prefix || key === prefix + id) return
  try {
    const from = closing ? sessionStorage : localStorage
    const to = closing ? localStorage : sessionStorage
    const raw = from.getItem(key)
    if (!raw || to.getItem(key) !== null) return
    to.setItem(key, raw)
    from.removeItem(key)
    if (!closing) pending.set(id, 'saving')
  } catch { failed(id, true) }
}

export function leaveEarlyWords(): void {
  for (const [id, key] of saved) if (pending.has(id)) move(id, key, true)
}

// A replacement native view can open before the previous view's read finishes.
// Only the view now showing the suffix can take it into its first host save.
const editor = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
export function openEarlyWords(id: string): void {
  const key = address(id)
  if (scope === prefix) return move(id, key, false)
  try {
    const raw = store().getItem(key)
    if (!raw) return
    const record = JSON.parse(raw)
    if (record.early) store().setItem(key, JSON.stringify({ ...record, editor }))
  } catch { failed(id, true) }
}

export function takeJoinedDraft(id: string): boolean {
  if (pending.get(id) !== 'joined') return false
  pending.set(id, 'saving')
  return true
}

// Until the first read there is no revision against which to save. Keep the
// suffix beside any unresolved choice. One storage write later replaces it
// with the combined, revisioned draft, never a second copy to append.
export const earlyWords: EarlyStore = {
  read(id) {
    if (pending.has(id) && failures.peek().has(id)) return undefined
    try {
      const key = address(id)
      const raw = store().getItem(key)
      if (!raw) return ''
      const { early, editor: owner } = JSON.parse(raw)
      if (scope !== prefix && owner && owner !== editor && !failures.peek().has(id)) return ''
      if (typeof early !== 'string') return ''
      pending.set(id, 'typing')
      saved.set(id, key)
      return early
    } catch {
      failed(id, true)
      return undefined
    }
  },
  write(id, text) {
    if (text) pending.set(id, 'typing')
    else pending.delete(id)
    try {
      const key = address(id)
      const raw = store().getItem(key)
      if (!raw && !text) return
      const record = raw ? JSON.parse(raw) : {}
      if (text || record.local) {
        saved.set(id, key)
        store().setItem(key, JSON.stringify({ ...record, early: text || undefined, editor: scope !== prefix && text ? editor : undefined }))
      } else {
        store().removeItem(key)
        saved.delete(id)
      }
      failed(id, false)
    } catch { failed(id, true) }
  },
  joined(id) { pending.set(id, 'joined') },
}
const failures = signal<ReadonlySet<string>>(new Set())

function failed(id: string, value: boolean) {
  if (failures.peek().has(id) === value) return
  const next = new Set(failures.peek())
  if (value) next.add(id)
  else next.delete(id)
  failures.value = next
}

export function choiceWarning(id: string): string {
  return failures.value.has(id) ? 'This page could not save its separate draft. Keep it open or copy your text. ' : ''
}

export const draftChoices: NonNullable<DraftEvents['choices']> = {
  read(id) {
    try {
      const key = address(id)
      const raw = store().getItem(key) ?? (key !== prefix + id ? store().getItem(prefix + id) : null)
      if (!raw) return
      const { revision, local, unsaved, over, sent, early } = JSON.parse(raw)
      if (early && !local) return
      const input = draftOf(local)
      if (
        !Number.isSafeInteger(revision) ||
        !input ||
        input.unrestored.length ||
        (over !== undefined && !Number.isSafeInteger(over))
      )
        throw new Error('Invalid draft choice')
      saved.set(id, key)
      if (unsaved && !early) pending.set(id, 'saving')
      return { revision, local: input.draft, ...(unsaved === true && { unsaved, over, sent: draftOf(sent)?.draft }) }
    } catch {
      failed(id, true)
      return undefined
    }
  },
  write(id, choice) {
    if (!choice && !saved.has(id)) return
    try {
      const key = address(id)
      if (choice) {
        saved.set(id, key)
        store().setItem(key, JSON.stringify(choice))
        if (pending.has(id)) pending.set(id, 'saving')
      } else {
        if (pending.has(id) && pending.get(id) !== 'saving') return
        store().removeItem(key)
        pending.delete(id)
        saved.delete(id)
      }
      if (key !== prefix + id) store().removeItem(prefix + id)
      failed(id, false)
    } catch {
      failed(id, true)
    }
  },
}

/** Closing a tab releases its address. Only a confirmed save releases the chat's text. */
export function retainChoices(keep: ReadonlySet<string>) {
  for (const [id, key] of saved) if (!keep.has(id)) {
    if (key === prefix + id && !pending.has(id)) draftChoices.write(id, undefined)
    else if (pending.has(id)) move(id, key, true)
    saved.delete(id)
  }
  for (const id of pending.keys()) if (!keep.has(id)) pending.delete(id)
  for (const id of failures.peek()) if (!keep.has(id)) failed(id, false)
}
