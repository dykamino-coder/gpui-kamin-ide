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

function address(id: string, byTab = false): string {
  const tab = tabs.peek().find(item => item.id === id)
  if (!tab?.account && !tab?.chatKey) return prefix + id
  const chat = !byTab && tab.chatKey
  return scope + JSON.stringify([tab.account, chat ? 'chat' : 'tab', chat || id])
}

const failures = signal<ReadonlySet<string>>(new Set())
function failed(id: string, value: boolean) {
  if (failures.peek().has(id) === value) return
  const next = new Set(failures.peek())
  if (value) next.add(id)
  else next.delete(id)
  failures.value = next
}

export const hasUnsavedChoice = (): boolean => failures.peek().size > 0

export function choiceWarning(id: string): string {
  return failures.value.has(id) ? 'This page could not save its separate draft. Keep it open or copy your text. ' : ''
}

// Pin the chat address and the exact record this editor last read or wrote.
// A replacement native view claims even unchanged text before its first read.
interface Copy { key: string; raw: string | null; early: boolean; images: Map<string, string> }
const copies = new Map<string, Copy>()
const editor = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
let sequence = 0

// Keep previews immutable. Both the edit in flight and the next edit can
// refer to the same picture. Only the short record changes on a keystroke.
function unpack(storage: Storage, key: string, raw: string, images = new Map<string, string>()) {
  return JSON.parse(raw, (field, value) => {
    if (field !== 'dataUri' || typeof value?.preview !== 'string') return value
    const file = key + ':preview:' + value.preview
    const data = storage.getItem(file)
    if (data === null) throw Error('Missing draft preview')
    images.set(data, value.preview)
    return data
  })
}

// Publish the record last. A failed write leaves the previous version usable.
function publish(storage: Storage, key: string, raw: string | null, before: Map<string, string>, after: Map<string, string>) {
  const image = (id: string) => key + ':preview:' + id
  try {
    for (const [data, id] of after) if (!before.has(data)) storage.setItem(image(id), data)
    if (raw === null) storage.removeItem(key)
    else storage.setItem(key, raw)
  } catch (error) {
    for (const [data, id] of after) if (!before.has(data)) storage.removeItem(image(id))
    throw error
  }
  for (const [data, id] of before) if (!after.has(data)) storage.removeItem(image(id))
}

function move(key: string, raw: string, from: Storage, to: Storage, destination = key) {
  const images = new Map<string, string>()
  unpack(from, key, raw, images)
  publish(to, destination, raw, new Map(), images)
  publish(from, key, null, images, new Map())
}

function current(id: string): Copy | undefined {
  let copy = copies.get(id)
  const key = copy?.key ?? address(id)
  const raw = store().getItem(key)
  if (copy) return copy.raw === raw ? copy : undefined
  const images = new Map<string, string>()
  copy = { key, raw, early: !!raw && !!unpack(store(), key, raw, images).early, images }
  copies.set(id, copy)
  return copy
}

function replace(id: string, copy: Copy, record: object | null): void {
  const images = new Map<string, string>()
  const raw = record && JSON.stringify(record, (field, data) => {
    if (field !== 'dataUri' || typeof data !== 'string') return data
    const preview = images.get(data) ?? copy.images.get(data) ?? editor + '-' + ++sequence
    images.set(data, preview)
    return { preview }
  })
  if (raw !== copy.raw) {
    publish(store(), copy.key, raw, copy.images, images)
    copy.images = images
    copy.raw = raw
  }
  const legacy = prefix + id
  const previous = copy.key !== legacy && store().getItem(legacy)
  if (previous) {
    const files = new Map<string, string>()
    unpack(store(), legacy, previous, files)
    publish(store(), legacy, null, files, new Map())
  }
  failed(id, false)
}

// Independent browser windows edit in sessionStorage. Hand an unconfirmed
// draft to a future window on departure, without replacing another window's.
function handOver(id: string, copy: Copy): void {
  if (!copy.raw || copy.key === prefix + id) return
  try {
    const destination = copy.key === address(id, true) ? address(id) : copy.key
    if (scope !== prefix && destination === copy.key) return
    const from = store()
    const to = scope === prefix ? localStorage : from
    if (from.getItem(copy.key) !== copy.raw || to.getItem(destination) !== null) return
    move(copy.key, copy.raw, from, to, destination)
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
      if (raw) move(key, raw, localStorage, sessionStorage)
    }
    // A new tab can get its permanent chat key only after the editor opened.
    // Claim its pending edit once, including previews, within the same account.
    const provisional = address(id, true)
    if (provisional !== key && !store().getItem(key)) {
      const from = scope === prefix && !sessionStorage.getItem(provisional) ? localStorage : store()
      const pending = from.getItem(provisional)
      if (pending) move(provisional, pending, from, store(), key)
    }
    copies.delete(id)
    const copy = current(id)
    if (scope !== prefix && copy?.raw)
      replace(id, copy, { ...unpack(store(), key, copy.raw), editor })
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
      const record = copy.raw ? unpack(store(), copy.key, copy.raw) : {}
      copy.early = !!text
      replace(id, copy, text || record.local ? { ...record, early: text || undefined } : null)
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
      const { revision, local, unsaved, over, sent, early } = unpack(store(), copy.raw ? copy.key : prefix + id, raw)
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
      replace(id, copy, choice ? { ...choice, editor } : null)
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
