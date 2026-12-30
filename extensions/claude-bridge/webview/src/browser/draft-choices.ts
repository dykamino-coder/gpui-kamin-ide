// The same record holds the suffix before the first read, then the whole
// revisioned input (including a clear) until the host has it.
import { signal } from '@preact/signals'
import type { DraftEvents } from '@kamin/bridge-client/composer'
import { draftOf } from '@kamin/bridge-contracts/workspace-draft'
import type { EarlyStore } from '../lib/early-draft'
import { tabs } from '../signals/tabs'

const prefix = 'bridge-draft-choice:' + encodeURIComponent(globalThis.location?.pathname ?? '') + ':'
let scope = prefix
let store = (): Storage => sessionStorage
export function keepChoicesIn(storage: () => Storage): void {
  store = storage
  scope = 'bridge-draft-choice:native:'
}

function address(id: string): string {
  const tab = tabs.peek().find(item => item.id === id)
  if (!tab?.account && !tab?.chatKey) return prefix + id
  return scope + JSON.stringify([tab.account, tab.chatKey ? 'chat' : 'tab', tab.chatKey ?? id])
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

// Pin the chat address and the exact record this editor last read or wrote.
// A replacement native view claims even unchanged text before its first read.
interface Copy { key: string; raw: string | null; early: boolean }
const copies = new Map<string, Copy>()
const editor = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')

function current(id: string): Copy | undefined {
  let copy = copies.get(id)
  const key = copy?.key ?? address(id)
  const raw = store().getItem(key)
  if (copy) return copy.raw === raw ? copy : undefined
  copy = { key, raw, early: !!raw && !!JSON.parse(raw).early }
  copies.set(id, copy)
  return copy
}

function replace(id: string, copy: Copy, raw: string | null): void {
  if (raw !== copy.raw) {
    if (raw === null) store().removeItem(copy.key)
    else store().setItem(copy.key, raw)
    copy.raw = raw
  }
  if (copy.key !== prefix + id) store().removeItem(prefix + id)
  failed(id, false)
}

// Independent browser windows edit in sessionStorage. Hand an unconfirmed
// draft to a future window on departure, without replacing another window's.
function handOver(id: string, copy: Copy): void {
  if (scope !== prefix || !copy.raw || copy.key === prefix + id) return
  try {
    const { early, unsaved } = JSON.parse(copy.raw)
    if (!early && !unsaved) return
    if (sessionStorage.getItem(copy.key) !== copy.raw || localStorage.getItem(copy.key) !== null) return
    localStorage.setItem(copy.key, copy.raw)
    sessionStorage.removeItem(copy.key)
  } catch { failed(id, true) }
}

export function leaveEarlyWords(): void {
  for (const [id, copy] of copies) handOver(id, copy)
}

export function openEarlyWords(id: string): void {
  try {
    const key = address(id)
    if (scope === prefix && key !== prefix + id && !sessionStorage.getItem(key)) {
      const raw = localStorage.getItem(key)
      if (raw) {
        sessionStorage.setItem(key, raw)
        localStorage.removeItem(key)
      }
    }
    copies.delete(id)
    const copy = current(id)
    if (scope !== prefix && copy?.raw)
      replace(id, copy, JSON.stringify({ ...JSON.parse(copy.raw), editor }))
  } catch { failed(id, true) }
}

export const earlyWords: EarlyStore = {
  read(id) {
    if (failures.peek().has(id)) return undefined
    try {
      const raw = current(id)?.raw
      const early = raw && JSON.parse(raw).early
      return typeof early === 'string' ? early : ''
    } catch { failed(id, true); return undefined }
  },
  write(id, text) {
    try {
      const copy = current(id)
      if (!copy || (!text && !copy.early)) return
      const record = copy.raw ? JSON.parse(copy.raw) : {}
      copy.early = !!text
      replace(id, copy, text || record.local ? JSON.stringify({ ...record, early: text || undefined }) : null)
    } catch { failed(id, true) }
  },
}

export const draftChoices: NonNullable<DraftEvents['choices']> = {
  read(id) {
    try {
      const copy = current(id)
      if (!copy) return
      const raw = copy.raw ?? (copy.key !== prefix + id ? store().getItem(prefix + id) : null)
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
      return { revision, local: input.draft, ...(unsaved === true && { unsaved, over, sent: draftOf(sent)?.draft }) }
    } catch {
      failed(id, true)
      return undefined
    }
  },
  write(id, choice) {
    if (!choice && !copies.has(id)) return
    try {
      const copy = current(id)
      // A read confirms only the host prefix, never the suffix still in the field.
      if (!copy || (!choice && copy.early)) return
      copy.early = false
      replace(id, copy, choice ? JSON.stringify({ ...choice, editor }) : null)
    } catch { failed(id, true) }
  },
}

export function retainChoices(keep: ReadonlySet<string>) {
  for (const [id, copy] of copies) if (!keep.has(id)) {
    handOver(id, copy)
    if (copy.key === prefix + id && copy.raw && !copy.early && !JSON.parse(copy.raw).unsaved)
      draftChoices.write(id, undefined)
    copies.delete(id)
  }
  for (const id of failures.peek()) if (!keep.has(id)) failed(id, false)
}
