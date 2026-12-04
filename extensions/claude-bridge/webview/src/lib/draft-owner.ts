// Async input belongs to one draft or outgoing message, never to a textarea.
import { signal } from '@preact/signals'
import { activeTabId } from '../signals/tabs'
import type { FileAttachment } from '../signals/ui'
import { storage } from './storage'
import { inputDraftPort } from './input-draft-port'
import type { WorkspaceDraft } from '../../shared/workspace-draft'

export interface DraftOwner { readonly tabId: string; readonly generation: number }
interface OwnedValue {
  owner: DraftOwner; value: WorkspaceDraft; applied: Set<string>
  nextOrder: number; order: Map<string, number>; attachmentOrder: Map<string, number>
}
interface Entry {
  current: OwnedValue; generation: number; outgoing: OutgoingDraft[]
  savedOutgoing?: WorkspaceDraft['outgoing']
  listeners: Set<(value: WorkspaceDraft) => void>; loading?: Promise<void>
  loaded: boolean; unwatch?: () => void; timer?: ReturnType<typeof setTimeout>; persisted?: WorkspaceDraft
}
export interface OutgoingDraft {
  id: string; owner: DraftOwner; readonly value: WorkspaceDraft
  context: Promise<string>; status: 'preparing' | 'blocked'
  finished: Promise<void>
  finish(sent: boolean): void; restore(): boolean; discard(): void
}
export interface DraftOperation {
  id: string; owner: DraftOwner; label: string
  status: 'pending' | 'failed' | 'cancelled'; error?: string
  retry: () => void; discard: () => void; done: Promise<void>
}
const entries = new Map<string, Entry>()
const states = new Map<DraftOwner, OwnedValue>()
let retained: Set<string> | undefined
export const outgoingDrafts = signal<OutgoingDraft[]>([])
export const draftOperations = signal<DraftOperation[]>([])
const operationChanges = new Set<() => void>()
function publish(): void {
  draftOperations.value = [...draftOperations.peek()]
  outgoingDrafts.value = [...entries.values()].flatMap(e => e.outgoing)
  for (const changed of [...operationChanges]) changed()
}
function owned(tabId: string, generation: number, value: WorkspaceDraft): OwnedValue {
  const state = { owner: { tabId, generation }, value: { text: value.text, attachments: value.attachments },
    applied: new Set<string>(), nextOrder: 0, order: new Map<string, number>(), attachmentOrder: new Map<string, number>() }
  states.set(state.owner, state)
  return state
}
function forget(state: OwnedValue): void {
  states.delete(state.owner)
  state.applied.clear(); state.order.clear(); state.attachmentOrder.clear()
}
function release(tabId: string): void {
  const e = entries.get(tabId)
  if (!e || !retained || retained.has(tabId) || e.listeners.size) return
  flushOwnedDraft(e.current.owner)
  // Remove first so cancellation cannot re-enter release for this entry.
  entries.delete(tabId)
  for (const item of e.outgoing) item.finish(false)
  for (const op of draftOperations.peek().filter(op => op.owner.tabId === tabId)) op.discard()
  for (const state of [...states.values()]) if (state.owner.tabId === tabId) forget(state)
  e.unwatch?.()
  publish()
}
export function retainOwnedDrafts(ids: string[]): void {
  retained = new Set(ids)
  for (const id of entries.keys()) release(id)
}
function persistedValue(e: Entry): WorkspaceDraft {
  return { ...e.current.value, ...(e.savedOutgoing?.length ? { outgoing: e.savedOutgoing } : {}) }
}
function save(e: Entry): void {
  const port = inputDraftPort()
  if (port) port.save(e.current.owner.tabId, persistedValue(e))
  else {
    clearTimeout(e.timer)
    e.timer = setTimeout(() => flushOwnedDraft(e.current.owner), 400)
  }
}
function changedOutgoing(e: Entry): void {
  e.savedOutgoing = e.outgoing.map(item => ({ id: item.id, ...item.value }))
  save(e)
  publish()
}
function project(e: Entry): void {
  for (const listener of e.listeners) listener(e.current.value)
}
function makeOutgoing(e: Entry, state: OwnedValue, context: Promise<string>, id: string = crypto.randomUUID(), blocked = false): OutgoingDraft {
  // Capture rejection now; FIFO may await an earlier file before this context.
  void context.catch(() => {})
  let finish!: () => void
  const finished = new Promise<void>(resolve => { finish = resolve })
  const item: OutgoingDraft = {
    id, owner: state.owner, get value() { return state.value }, context,
    finished,
    status: blocked ? 'blocked' : 'preparing',
    finish(sent) {
      if (entries.get(state.owner.tabId) !== e) { finish(); return }
      if (!e.outgoing.includes(item)) return
      finish()
      if (!sent) {
        item.status = 'blocked'
        if (item.restore()) return
        changedOutgoing(e)
        return
      }
      e.outgoing = e.outgoing.filter(other => other !== item)
      forget(state)
      changedOutgoing(e)
      release(state.owner.tabId)
    },
    restore() {
      if (!e.outgoing.includes(item) || e.current.value.text || e.current.value.attachments.length ||
          draftOperations.peek().some(op => op.owner === e.current.owner)) return false
      forget(e.current)
      e.current = state
      e.outgoing = e.outgoing.filter(other => other !== item)
      finish()
      changedOutgoing(e)
      project(e)
      return true
    },
    discard() {
      if (!e.outgoing.includes(item)) return
      e.outgoing = e.outgoing.filter(other => other !== item)
      finish()
      for (const op of draftOperations.peek().filter(op => op.owner === state.owner)) op.discard()
      forget(state)
      changedOutgoing(e)
    },
  }
  return item
}
function entry(tabId: string): Entry {
  const existing = entries.get(tabId)
  if (existing) return existing
  const port = inputDraftPort()
  let attachments: FileAttachment[] = []
  if (!port) {
    try {
      const saved: unknown = JSON.parse(storage.getItem('input-attachments:' + tabId) ?? '[]')
      if (!Array.isArray(saved) || saved.some(item => !item ||
          !['path', 'name', 'ext'].every(key => typeof item[key] === 'string') ||
          (item.dataUri !== undefined && typeof item.dataUri !== 'string'))) throw new Error('Invalid saved attachments')
      attachments = saved
    } catch (error) { console.warn('Could not restore draft attachments', error) }
  }
  const e: Entry = { current: owned(tabId, 0, { text: port ? '' : storage.getItem('input-draft:' + tabId) ?? '', attachments }),
    generation: 0, outgoing: [], loaded: !port, listeners: new Set() }
  e.persisted = e.current.value
  entries.set(tabId, e)
  const loadOutgoing = (value: WorkspaceDraft): void => {
    for (const item of e.outgoing) { const state = states.get(item.owner); if (state) forget(state) }
    e.outgoing = (value.outgoing ?? []).map(item => makeOutgoing(e, owned(tabId, ++e.generation, item), Promise.resolve(''), item.id, true))
    e.savedOutgoing = value.outgoing
    publish()
  }
  if (port) {
    e.loading = new Promise(resolve => {
      e.unwatch = port.watch(tabId, value => {
        e.loaded = true
        e.current.value = { text: value.text, attachments: value.attachments }
        loadOutgoing(value)
        project(e)
        resolve()
      })
    })
  } else {
    try {
      const saved = JSON.parse(storage.getItem('input-outgoing:' + tabId) ?? '[]')
      if (!Array.isArray(saved) || saved.some(item => !item || typeof item.id !== 'string' || typeof item.text !== 'string' || !Array.isArray(item.attachments))) throw new Error('Invalid saved outgoing messages')
      if (saved.length) { loadOutgoing({ ...e.current.value, outgoing: saved }); e.persisted = persistedValue(e) }
    } catch (error) { console.warn('Could not restore outgoing messages', error) }
  }
  return e
}
export function captureDraftOwner(): DraftOwner | undefined {
  const tabId = activeTabId.peek()
  return tabId ? entry(tabId).current.owner : undefined
}
export function draftOwner(tabId: string): DraftOwner { return entry(tabId).current.owner }
export function ownsDraft(owner: DraftOwner): boolean { return states.has(owner) }
export function draftValue(owner: DraftOwner): WorkspaceDraft { return states.get(owner)?.value ?? { text: '', attachments: [] } }
export function writeDraft(owner: DraftOwner, value: WorkspaceDraft): void {
  const e = entries.get(owner.tabId)
  if (!e || e.current.owner !== owner) return
  const before = e.current.value
  if (before.text === value.text && before.attachments === value.attachments) return
  e.current.value = value
  save(e)
  project(e)
}
export function flushOwnedDraft(owner: DraftOwner): void {
  const e = entries.get(owner.tabId)
  if (!e || inputDraftPort()) return
  clearTimeout(e.timer); e.timer = undefined
  const value = persistedValue(e)
  if (e.persisted?.text !== value.text) storage.setItem('input-draft:' + owner.tabId, value.text)
  if (e.persisted?.attachments !== value.attachments) storage.setItem('input-attachments:' + owner.tabId, JSON.stringify(value.attachments))
  if (e.persisted?.outgoing !== value.outgoing) storage.setItem('input-outgoing:' + owner.tabId, JSON.stringify(value.outgoing ?? []))
  e.persisted = value
}
export function bindOwnedDraft(tabId: string, apply: (value: WorkspaceDraft) => void): () => void {
  const e = entry(tabId)
  if (!inputDraftPort() && !e.timer) {
    e.current.value = { ...e.current.value, text: storage.getItem('input-draft:' + tabId) ?? '' }
    // Background rejected-input restoration writes storage outside this owner.
    e.persisted = persistedValue(e)
  }
  e.listeners.add(apply)
  if (e.loaded) apply(e.current.value)
  return () => { e.listeners.delete(apply); release(tabId) }
}
// Enter moves the complete owner into FIFO; the field gets a fresh owner now.
export function prepareOwnedDraft(owner: DraftOwner, context = Promise.resolve('')): OutgoingDraft {
  const e = entry(owner.tabId)
  if (e.current.owner !== owner) throw new Error('Draft is no longer current')
  const item = makeOutgoing(e, e.current, context)
  e.outgoing.push(item)
  e.current = owned(owner.tabId, ++e.generation, { text: '', attachments: [] })
  changedOutgoing(e)
  project(e)
  return item
}
export function resetOwnedDraft(tabId: string): void {
  const e = entry(tabId)
  for (const op of draftOperations.peek().filter(op => op.owner === e.current.owner)) op.discard()
  forget(e.current)
  e.current = owned(tabId, ++e.generation, { text: '', attachments: [] })
  save(e); project(e); publish()
}
export function applyDraftResult(owner: DraftOwner, id: string, result: { text?: string; attachments?: FileAttachment[] }): void {
  const state = states.get(owner)
  const e = entries.get(owner.tabId)
  if (!state || !e || state.applied.has(id)) return
  let attachments = state.value.attachments
  if (result.attachments?.length) {
    const order = state.order.get(id) ?? state.nextOrder++
    state.order.set(id, order)
    for (const attachment of result.attachments) state.attachmentOrder.set(attachment.path, order)
    const later = attachments.findIndex(item => (state.attachmentOrder.get(item.path) ?? -1) > order)
    const index = later < 0 ? attachments.length : later
    attachments = [...attachments.slice(0, index), ...result.attachments, ...attachments.slice(index)]
  }
  const next = { text: state.value.text + (result.text ?? ''), attachments }
  if (e.current === state) writeDraft(owner, next)
  else { state.value = next; changedOutgoing(e) }
  state.applied.add(id)
}
export function startDraftOperation(owner: DraftOwner, label: string,
  task: ((id: string, signal: AbortSignal) => Promise<{ text?: string; attachments?: FileAttachment[] }>) | undefined): DraftOperation {
  const id = crypto.randomUUID()
  const state = states.get(owner)
  if (state) state.order.set(id, state.nextOrder++)
  const controller = new AbortController()
  let running = false
  let cancel!: () => void
  const cancelled = new Promise<void>(resolve => { cancel = resolve })
  const op: DraftOperation = { id, owner, label, status: 'pending', done: Promise.resolve(),
    retry: run, discard: () => {
      op.status = 'cancelled'; task = undefined; controller.abort(); cancel()
      draftOperations.value = draftOperations.peek().filter(item => item !== op)
      publish(); release(owner.tabId)
    } }
  function run(): void {
    if (running || op.status === 'cancelled' || !task) return
    running = true; op.status = 'pending'; op.error = undefined
    const work = (async () => {
      try {
        const e = entries.get(owner.tabId)
        if (e?.loading) await e.loading
        controller.signal.throwIfAborted()
        if (!ownsDraft(owner)) { op.discard(); return }
        const result = await task!(id, controller.signal)
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        applyDraftResult(owner, id, result)
        draftOperations.value = draftOperations.peek().filter(item => item !== op)
        task = undefined
      } catch (error) {
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        op.status = 'failed'
        op.error = error instanceof Error ? error.message : String(error)
      } finally { running = false; publish(); release(owner.tabId) }
    })()
    op.done = Promise.race([work, cancelled])
    publish()
  }
  draftOperations.value = [...draftOperations.peek(), op]
  run()
  return op
}
export async function waitForDraftOperations(owner: DraftOwner, ids?: Set<string>, live: () => boolean = () => true): Promise<boolean> {
  while (ownsDraft(owner) && live()) {
    const operations = draftOperations.peek().filter(op => op.owner === owner && (!ids || ids.has(op.id)))
    if (operations.some(op => op.status === 'failed')) return false
    if (!operations.some(op => op.status === 'pending')) return true
    await new Promise<void>(resolve => {
      const changed = (): void => { operationChanges.delete(changed); resolve() }
      operationChanges.add(changed)
    })
  }
  return false
}
