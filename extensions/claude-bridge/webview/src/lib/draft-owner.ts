// Async input belongs to one draft generation, never to a textarea.
import { signal } from '@preact/signals'
import { activeTabId } from '../signals/tabs'
import type { FileAttachment } from '../signals/ui'
import { storage } from './storage'
import { inputDraftPort } from './input-draft-port'
import { emptyDraft, type WorkspaceDraft } from '../../shared/workspace-draft'
import { attachmentSnapshot, readLegacyDraft, writeDocumentDraft } from './legacy-drafts'
import { withReturned, type ReturnedBlock } from '../../shared/draft-return'

export interface DraftOwner { readonly tabId: string; readonly generation: number }
interface OwnedValue {
  owner: DraftOwner; value: WorkspaceDraft; applied: Set<string>
  nextOrder: number; order: Map<string, number>; attachmentOrder: Map<string, number>
}
interface Entry {
  current: OwnedValue; generation: number; snapshot?: ReturnType<typeof attachmentSnapshot>
  listeners: Set<(value: WorkspaceDraft) => void>; loading?: Promise<void>
  loaded: boolean; unwatch?: () => void; timer?: ReturnType<typeof setTimeout>; persisted: WorkspaceDraft
}
export type DraftOperationType = 'file' | 'file-picker' | 'microphone' | 'recording' | 'transcribing'
export interface DraftOperation {
  id: string; owner: DraftOwner; label: string; type: DraftOperationType
  status: 'pending' | 'failed' | 'cancelled'; error?: string
  retry: () => void; discard: () => void; done: Promise<void>
}
const entries = new Map<string, Entry>()
const states = new Map<DraftOwner, OwnedValue>()
let retained: Set<string> | undefined
export const draftOperations = signal<DraftOperation[]>([])
/** A native draft whose save or restore failed, per tab — shown by the composer
 *  (Retry writes it again). Cleared by the next successful save. */
export interface DraftSaveFailure { kind: 'save' | 'read'; reason: string }
export const draftSaveFailures = signal<ReadonlyMap<string, DraftSaveFailure>>(new Map())
function noteFailure(tabId: string, failure: DraftSaveFailure | null): void {
  const current = draftSaveFailures.peek()
  if (!failure && !current.has(tabId)) return
  const next = new Map(current)
  if (failure) next.set(tabId, failure)
  else next.delete(tabId)
  draftSaveFailures.value = next
}
const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
function publish(): void {
  draftOperations.value = [...draftOperations.peek()]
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
  for (const op of draftOperations.peek().filter(op => op.owner.tabId === tabId)) op.discard()
  for (const state of [...states.values()]) if (state.owner.tabId === tabId) forget(state)
  e.unwatch?.()
}
export function retainOwnedDrafts(ids: string[]): void {
  const previous = retained
  retained = new Set(ids)
  if (previous?.size) {
    for (const id of retained) previous.delete(id)
    // Only closed tabs remain. A later chat may reuse both tab and operation IDs.
    if (previous.size) {
      for (const id of previous) blocks.delete(id)
      for (const [key, tab] of returned) if (previous.has(tab)) returned.delete(key)
    }
  }
  for (const id of entries.keys()) release(id)
}
function save(e: Entry): void {
  const port = inputDraftPort()
  if (port) port.save(e.current.owner.tabId, e.current.value)
  else {
    clearTimeout(e.timer)
    e.timer = setTimeout(() => flushOwnedDraft(e.current.owner), 400)
  }
}
function project(e: Entry): void {
  for (const listener of e.listeners) listener(e.current.value)
}
function storedDraft(tabId: string): WorkspaceDraft {
  const saved = readLegacyDraft(tabId)
  if (saved?.notice) {
    console.warn('Could not restore draft attachments', saved.notice)
    noteFailure(tabId, { kind: 'read', reason: saved.notice })
  }
  return saved?.draft ?? emptyDraft()
}
function refreshDetached(e: Entry): void {
  const id = e.current.owner.tabId
  if (inputDraftPort() || e.listeners.size || e.timer || draftSaveFailures.peek().get(id)?.kind === 'save') return
  const snapshot = attachmentSnapshot(id)
  e.current.value = snapshot.refs === e.snapshot?.refs && snapshot.previews === e.snapshot?.previews
    ? { ...e.current.value, text: storage.getItem('input-draft:' + id) ?? '' }
    : storedDraft(id)
  e.persisted = e.current.value
  e.snapshot = snapshot
}
function entry(tabId: string): Entry {
  const existing = entries.get(tabId)
  if (existing) return existing
  const port = inputDraftPort()
  const persisted = port ? emptyDraft() : storedDraft(tabId)
  const e: Entry = { current: owned(tabId, 0, persisted), persisted,
    generation: 0, loaded: !port, listeners: new Set(), snapshot: port ? undefined : attachmentSnapshot(tabId) }
  entries.set(tabId, e)
  if (port) {
    e.loading = new Promise(resolve => {
      e.unwatch = port.watch(tabId, value => {
        e.loaded = true
        e.current.value = { text: value.text, attachments: value.attachments }
        project(e)
        resolve()
      })
    })
  }
  return e
}
export function captureDraftOwner(): DraftOwner | undefined {
  const tabId = activeTabId.peek()
  return tabId ? entry(tabId).current.owner : undefined
}
export function draftOwner(tabId: string): DraftOwner { return entry(tabId).current.owner }
/** Explicit restoration waits for persisted input and cannot overwrite another
 * generation or a draft typed while it was loading. Snapshot delivery never calls this. */
export async function restoreOwnedDraft(tabId: string, value: WorkspaceDraft, operationId: string): Promise<boolean> {
  const e = entry(tabId)
  const owner = e.current.owner
  if (e.loading) await e.loading
  if (e.current.owner !== owner || !e.loaded || e.current.applied.has(operationId)) return false
  const port = inputDraftPort()
  if (port) {
    if (!port.restore || !await port.restore(tabId, value)) return false
  } else {
    if (JSON.stringify(e.current.value) !== JSON.stringify(value) && (e.current.value.text || e.current.value.attachments.length)) return false
    writeDraft(owner, structuredClone(value))
    flushOwnedDraft(owner)
    if (draftSaveFailures.peek().get(tabId)?.kind === 'save') throw new Error('Could not save the restored draft')
  }
  e.current.applied.add(operationId)
  return true
}
export { withReturned, type ReturnedBlock } from '../../shared/draft-return'
const blocks = new Map<string, ReturnedBlock>()
function returnInto(tabId: string, draft: WorkspaceDraft, value: WorkspaceDraft): WorkspaceDraft {
  const next = withReturned(draft, value, blocks.get(tabId))
  blocks.set(tabId, next.block)
  return next.draft
}
const returned = new Map<string, string>()
/** The one way a refused submission comes back: its text AND attachments join
 * the tab's current draft (any generation, newer typing kept) exactly once per
 * operation. The browser host applies it atomically to its stored draft. */
export function returnToDraft(tabId: string, operationId: string, value: WorkspaceDraft): boolean {
  const key = JSON.stringify([tabId, operationId])
  if ((!value.text && !value.attachments.length) || returned.has(key)) return false
  returned.set(key, tabId)
  if (returned.size > 1024) returned.delete(returned.keys().next().value!)
  const port = inputDraftPort()
  if (port) {
    port.edit(tabId, draft => returnInto(tabId, draft, value))
    return true
  }
  const e = entry(tabId)
  refreshDetached(e)
  writeDraft(e.current.owner, returnInto(tabId, e.current.value, value))
  flushOwnedDraft(e.current.owner)
  return true
}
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
  const value = e.current.value
  const tabId = owner.tabId
  const preserveNotice = e.persisted.attachments === value.attachments && draftSaveFailures.peek().get(tabId)?.kind === 'read'
  try {
    writeDocumentDraft(tabId, value, e.persisted)
  } catch (error) {
    noteFailure(tabId, { kind: 'save', reason: `Draft not saved: ${reasonOf(error)}` })
    return
  }
  e.persisted = value; e.snapshot = attachmentSnapshot(tabId)
  if (!preserveNotice) noteFailure(tabId, null)
}
/** Write the tab's draft again after a failed save; dismiss a read failure. */
export function retryDraftSave(tabId: string): void {
  const e = entries.get(tabId)
  if (draftSaveFailures.peek().get(tabId)?.kind === 'read' || !e) { noteFailure(tabId, null); return }
  flushOwnedDraft(e.current.owner)
}
export function bindOwnedDraft(tabId: string, apply: (value: WorkspaceDraft) => void): () => void {
  const e = entry(tabId)
  refreshDetached(e)
  e.listeners.add(apply)
  if (e.loaded) apply(e.current.value)
  return () => { e.listeners.delete(apply); release(tabId) }
}
export function resetOwnedDraft(tabId: string): void {
  blocks.delete(tabId)
  const e = entry(tabId)
  for (const op of draftOperations.peek().filter(op => op.owner === e.current.owner)) op.discard()
  forget(e.current)
  e.current = owned(tabId, ++e.generation, { text: '', attachments: [] })
  save(e); project(e)
}
export function applyDraftResult(owner: DraftOwner, id: string, result: { text?: string; attachments?: FileAttachment[] }): void {
  const state = states.get(owner)
  const e = entries.get(owner.tabId)
  if (!state || !e || state.applied.has(id)) return
  if (!result.text && !result.attachments?.length) return
  refreshDetached(e)
  let attachments = state.value.attachments
  if (result.attachments?.length) {
    const order = state.order.get(id) ?? state.nextOrder++
    state.order.set(id, order)
    for (const attachment of result.attachments) state.attachmentOrder.set(attachment.path, order)
    const later = attachments.findIndex(item => (state.attachmentOrder.get(item.path) ?? -1) > order)
    const index = later < 0 ? attachments.length : later
    attachments = [...attachments.slice(0, index), ...result.attachments, ...attachments.slice(index)]
  }
  const text = state.value.text
  const next = { text: text + (result.text && text && !/\s$/.test(text) ? ' ' : '') + (result.text ?? ''), attachments }
  writeDraft(owner, next)
  state.applied.add(id)
}
export function startDraftOperation(owner: DraftOwner, label: string,
  task: ((id: string, signal: AbortSignal, setType: (type: DraftOperationType) => void) => Promise<{ text?: string; attachments?: FileAttachment[] }>) | undefined,
  type: DraftOperationType = 'file'): DraftOperation {
  const id = crypto.randomUUID()
  const state = states.get(owner)
  if (state) state.order.set(id, state.nextOrder++)
  const controller = new AbortController()
  let running = false
  let cancel!: () => void
  const cancelled = new Promise<void>(resolve => { cancel = resolve })
  const op: DraftOperation = { id, owner, label, type, status: 'pending', done: Promise.resolve(),
    retry: run, discard: () => {
      op.status = 'cancelled'; task = undefined; controller.abort(); cancel()
      draftOperations.value = draftOperations.peek().filter(item => item !== op)
      release(owner.tabId)
    } }
  function run(): void {
    if (running || op.status === 'cancelled' || !task) return
    running = true
    if (op.status === 'failed') { op.status = 'pending'; op.error = undefined; publish() }
    const work = (async () => {
      try {
        const e = entries.get(owner.tabId)
        if (e?.loading) await e.loading
        controller.signal.throwIfAborted()
        if (!ownsDraft(owner)) { op.discard(); return }
        const result = await task!(id, controller.signal, type => { op.type = type; publish() })
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        applyDraftResult(owner, id, result)
        draftOperations.value = draftOperations.peek().filter(item => item !== op)
        task = undefined
      } catch (error) {
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        op.status = 'failed'
        op.error = error instanceof Error ? error.message : String(error)
        publish()
      } finally { running = false; release(owner.tabId) }
    })()
    op.done = Promise.race([work, cancelled])
  }
  draftOperations.value = [...draftOperations.peek(), op]
  run()
  return op
}
