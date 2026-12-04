// Async input belongs to a draft, never to the textarea showing it later.
import { signal } from '@preact/signals'
import { activeTabId } from '../signals/tabs'
import type { FileAttachment } from '../signals/ui'
import { storage } from './storage'
import { inputDraftPort } from './input-draft-port'
import type { WorkspaceDraft } from '../../shared/workspace-draft'

export interface DraftOwner { readonly tabId: string; readonly generation: number }
interface Entry {
  owner: DraftOwner; value: WorkspaceDraft; applied: Set<string>
  listeners: Set<(value: WorkspaceDraft) => void>; loading?: Promise<void>
  nextOrder: number; order: Map<string, number>; attachmentOrder: Map<string, number>
}
export interface DraftOperation {
  id: string; owner: DraftOwner; label: string
  status: 'pending' | 'failed' | 'cancelled'; error?: string
  retry: () => void; discard: () => void; done: Promise<void>
}
const entries = new Map<string, Entry>()
const operationChanges = new Set<() => void>()
export const draftOperations = signal<DraftOperation[]>([])
function publish(): void {
  draftOperations.value = [...draftOperations.peek()]
  for (const changed of [...operationChanges]) changed()
}
function entry(tabId: string): Entry {
  let e = entries.get(tabId)
  if (e) return e
  const port = inputDraftPort()
  const attachments = storage.getItem('input-attachments:' + tabId)
  e = { owner: { tabId, generation: 0 }, value: {
    text: storage.getItem('input-draft:' + tabId) ?? '',
    attachments: attachments ? JSON.parse(attachments) : [],
  }, applied: new Set(), listeners: new Set(), nextOrder: 0, order: new Map(), attachmentOrder: new Map() }
  entries.set(tabId, e)
  if (port) {
    const target = e
    target.loading = new Promise(resolve => {
      port.watch(tabId, value => {
        target.value = value
        for (const listener of target.listeners) listener(value)
        resolve()
      })
    })
  }
  return e
}
export function captureDraftOwner(): DraftOwner | undefined {
  const tabId = activeTabId.peek()
  return tabId ? entry(tabId).owner : undefined
}
export function draftOwner(tabId: string): DraftOwner { return entry(tabId).owner }
export function ownsDraft(owner: DraftOwner): boolean { return entry(owner.tabId).owner === owner }
export function draftValue(owner: DraftOwner): WorkspaceDraft { return entry(owner.tabId).value }
export function writeDraft(owner: DraftOwner, value: WorkspaceDraft): void {
  const e = entry(owner.tabId)
  if (e.owner !== owner) return
  const before = e.value
  if (before.text === value.text && before.attachments === value.attachments) return
  e.value = value
  const port = inputDraftPort()
  if (port) port.save(owner.tabId, value)
  else {
    if (before.text !== value.text) storage.setItem('input-draft:' + owner.tabId, value.text)
    if (before.attachments !== value.attachments) {
      storage.setItem('input-attachments:' + owner.tabId, JSON.stringify(value.attachments))
    }
  }
  for (const listener of e.listeners) listener(value)
}
export function bindOwnedDraft(tabId: string, apply: (value: WorkspaceDraft) => void): () => void {
  const e = entry(tabId)
  // Preserve the existing background text restore contract on remount.
  if (!inputDraftPort()) e.value = { ...e.value, text: storage.getItem('input-draft:' + tabId) ?? '' }
  e.listeners.add(apply)
  if (!inputDraftPort() || inputDraftPort()!.ready(tabId)) apply(e.value)
  return () => { e.listeners.delete(apply) }
}
export function resetOwnedDraft(tabId: string): void {
  const e = entry(tabId)
  for (const op of draftOperations.peek().filter(op => op.owner === e.owner)) op.discard()
  e.owner = { tabId, generation: e.owner.generation + 1 }
  e.applied.clear()
  e.order.clear()
  e.attachmentOrder.clear()
  writeDraft(e.owner, { text: '', attachments: [] })
  publish()
}
export function applyDraftResult(owner: DraftOwner, id: string, result: { text?: string; attachments?: FileAttachment[] }): void {
  const e = entry(owner.tabId)
  if (e.owner !== owner || e.applied.has(id)) return
  const before = e.value
  let attachments = before.attachments
  if (result.attachments?.length) {
    const order = e.order.get(id) ?? e.nextOrder++
    e.order.set(id, order)
    for (const attachment of result.attachments) e.attachmentOrder.set(attachment.path, order)
    const later = attachments.findIndex(item => (e.attachmentOrder.get(item.path) ?? -1) > order)
    const index = later < 0 ? attachments.length : later
    attachments = [...attachments.slice(0, index), ...result.attachments, ...attachments.slice(index)]
  }
  const next = {
    text: before.text + (result.text ?? ''),
    attachments,
  }
  writeDraft(owner, next)
  e.applied.add(id)
}
export function startDraftOperation(owner: DraftOwner, label: string,
  task: (id: string, signal: AbortSignal) => Promise<{ text?: string; attachments?: FileAttachment[] }>): DraftOperation {
  const id = crypto.randomUUID()
  const e = entry(owner.tabId)
  e.order.set(id, e.nextOrder++)
  const controller = new AbortController()
  let running = false
  let cancel!: () => void
  const cancelled = new Promise<void>(resolve => { cancel = resolve })
  const op: DraftOperation = { id, owner, label, status: 'pending', done: Promise.resolve(),
    retry: run, discard: () => {
      op.status = 'cancelled'
      controller.abort()
      cancel()
      draftOperations.value = draftOperations.peek().filter(item => item !== op)
      publish()
    } }
  function run(): void {
    if (running || op.status === 'cancelled') return
    running = true; op.status = 'pending'; op.error = undefined
    const work = (async () => {
      try {
        const e = entry(owner.tabId)
        if (e.loading) await e.loading
        controller.signal.throwIfAborted()
        const result = await task(id, controller.signal)
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        applyDraftResult(owner, id, result)
        draftOperations.value = draftOperations.peek().filter(item => item !== op)
      } catch (error) {
        if (op.status === 'cancelled' || !ownsDraft(owner)) return
        op.status = 'failed'
        op.error = error instanceof Error ? error.message : String(error)
      } finally { running = false; publish() }
    })()
    op.done = Promise.race([work, cancelled])
    publish()
  }
  draftOperations.value = [...draftOperations.peek(), op]
  run()
  return op
}
export async function waitForDraftOperations(owner: DraftOwner): Promise<boolean> {
  while (ownsDraft(owner)) {
    const operations = draftOperations.peek().filter(op => op.owner === owner)
    if (operations.some(op => op.status === 'failed')) return false
    const pending = operations.filter(op => op.status === 'pending')
    if (!pending.length) return true
    await new Promise<void>(resolve => {
      const changed = (): void => { operationChanges.delete(changed); resolve() }
      operationChanges.add(changed)
    })
  }
  return false
}
