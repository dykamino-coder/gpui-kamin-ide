// CAS-клиент черновиков: неподтверждённые записи не воспроизводятся после reconnect.
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftUpdate, type WorkspaceDraftWireReply, type WorkspaceDraftState, type WorkspaceDraftWireState } from '../../shared/workspace-draft'
export type DraftStatus = 'loading' | 'saved' | 'saving' | 'conflict' | 'unsaved'
interface Entry {
  state: WorkspaceDraftState; loaded: boolean; desired?: WorkspaceDraft; serial: number
  flight?: { base: number; value: WorkspaceDraft }; blocked: boolean; status: DraftStatus
  listeners: Set<(value: WorkspaceDraft) => void>
}
interface Calls {
  get(id: string): Promise<WorkspaceDraftState>
  update(id: string, revision: number, value: WorkspaceDraftUpdate): Promise<WorkspaceDraftWireReply>
}
const equalAttachments = (a: WorkspaceDraft['attachments'], b: WorkspaceDraft['attachments']) => a === b ||
  a.length === b.length && a.every((item, index) => {
    const other = b[index]
    return item.path === other.path && item.name === other.name && item.ext === other.ext && item.dataUri === other.dataUri
  })
const equal = (a: WorkspaceDraft, b: WorkspaceDraft) => a.text === b.text && equalAttachments(a.attachments, b.attachments)

export class WorkspaceDraftClient {
  private entries = new Map<string, Entry>()
  private retained?: Set<string>
  private manifests = new WeakMap<WorkspaceDraft['attachments'], WorkspaceDraft['attachments']>()
  constructor(private calls: Calls, private changed: () => void = () => {}) {}
  private snapshot(value: WorkspaceDraft): WorkspaceDraft {
    let attachments = this.manifests.get(value.attachments)
    if (!attachments) {
      attachments = value.attachments.map(item => Object.freeze({ ...item }))
      Object.freeze(attachments)
      this.manifests.set(value.attachments, attachments)
      this.manifests.set(attachments, attachments)
    }
    return { text: value.text, attachments }
  }
  private entry(id: string): Entry {
    let entry = this.entries.get(id)
    if (!entry) {
      entry = { state: { revision: 0, value: emptyDraft() }, loaded: false, serial: 0,
        blocked: false, status: 'loading', listeners: new Set() }
      this.entries.set(id, entry)
    }
    return entry
  }
  status(id: string): DraftStatus { return this.entry(id).status }
  watch(id: string, apply: (value: WorkspaceDraft) => void): () => void {
    const entry = this.entry(id)
    entry.listeners.add(apply)
    if (entry.loaded) apply(this.snapshot(entry.desired ?? entry.state.value))
    else void this.read(id)
    return () => {
      entry.listeners.delete(apply)
      if (this.retained && !this.retained.has(id) && !entry.listeners.size) this.entries.delete(id)
    }
  }
  private emit(entry: Entry): void {
    for (const listener of entry.listeners) listener(this.snapshot(entry.state.value))
  }
  observe(id: string, incoming: WorkspaceDraftWireState): void {
    const entry = this.entries.get(id)
    if (!entry || incoming.revision <= entry.state.revision) return
    const attachments = incoming.value.attachments ??
      (incoming.manifest !== undefined && incoming.manifest === entry.state.manifest ? entry.state.value.attachments : undefined)
    if (!attachments) { void this.read(id); return }
    const state: WorkspaceDraftState = { ...incoming, value: this.snapshot({ text: incoming.value.text, attachments }) }
    const own = entry.flight && state.revision === entry.flight.base + 1 && equal(state.value, entry.flight.value)
    if (own) state.value.attachments = entry.flight!.value.attachments
    entry.state = state
    if (entry.desired === undefined) { this.emit(entry); entry.status = 'saved' }
    else if (!own) { entry.blocked = true; entry.status = 'conflict' }
    this.changed()
  }
  save(id: string, value: WorkspaceDraft): void {
    const entry = this.entry(id)
    value = this.snapshot(value)
    if (entry.desired !== undefined && equal(value, entry.desired)) return
    if (entry.loaded && entry.desired === undefined && equal(value, entry.state.value)) return
    entry.desired = value
    entry.serial++
    if (!entry.blocked) entry.status = 'saving'
    this.changed()
    void this.pump(id, entry)
  }
  /** A live action in this browser, including a delivery refusal it received. */
  async edit(id: string, change: (value: WorkspaceDraft) => WorkspaceDraft): Promise<void> {
    const entry = this.entry(id)
    if (!entry.loaded) await this.read(id)
    const value = change(structuredClone(entry.desired ?? entry.state.value))
    this.save(id, value)
    for (const listener of entry.listeners) listener(structuredClone(value))
  }
  /** Explicit navigation action: acknowledge only a durable CAS. A fresh read
   * protects another window; equality recovers an accepted write whose reply was lost. */
  async restore(id: string, value: WorkspaceDraft): Promise<boolean> {
    const entry = this.entry(id)
    if (entry.desired || entry.flight || entry.blocked) return false
    const serial = entry.serial
    value = this.snapshot(value)
    try {
      const state = await this.calls.get(id)
      if (this.entries.get(id) !== entry || entry.serial !== serial || entry.flight || entry.blocked) return false
      if (state.revision < entry.state.revision) return false
      entry.state = { ...state, value: this.snapshot(state.value) }
      entry.loaded = true
      if (equal(state.value, value)) { this.emit(entry); return true }
      if (state.value.text || state.value.attachments.length) { this.emit(entry); return false }
      entry.flight = { base: state.revision, value }
      const result = await this.calls.update(id, state.revision, value)
      this.observe(id, result.state)
      return result.accepted
    } catch { return false }
    finally {
      // A local edit made during this request retains its own value and is saved next.
      if (entry.flight?.value === value) {
        entry.flight = undefined
        if (!entry.blocked && entry.desired !== undefined) void this.pump(id, entry)
      }
      this.changed()
    }
  }
  resolve(id: string, keepLocal: boolean): void {
    const entry = this.entry(id)
    if (!entry.loaded || entry.flight) return
    entry.blocked = false
    if (!keepLocal) { entry.desired = undefined; entry.status = 'saved'; this.emit(entry) }
    else { entry.status = 'saving'; void this.pump(id, entry) }
    this.changed()
  }
  private async pump(id: string, entry: Entry): Promise<void> {
    if (!entry.loaded || entry.flight || entry.blocked || entry.desired === undefined) return
    const serial = entry.serial
    const flight = { base: entry.state.revision, value: entry.desired }
    entry.flight = flight
    try {
      const patch: WorkspaceDraftUpdate = { text: flight.value.text }
      if (!equalAttachments(flight.value.attachments, entry.state.value.attachments)) patch.attachments = flight.value.attachments
      const result = await this.calls.update(id, flight.base, patch)
      this.observe(id, result.state)
      // Refused, but the store already holds this value (the host cleared the
      // draft of an accepted message first): nothing conflicts.
      const holds = entry.state.revision >= result.state.revision && equal(entry.state.value, flight.value)
      if (!result.accepted && !holds) { entry.blocked = true; entry.status = 'conflict' }
      else if (!entry.blocked && serial === entry.serial) {
        entry.desired = undefined
        entry.status = 'saved'
      }
    } catch { entry.blocked = true; entry.status = 'unsaved' }
    finally {
      entry.flight = undefined
      this.changed()
      if (!entry.blocked && entry.desired !== undefined) void this.pump(id, entry)
    }
  }
  private async read(id: string): Promise<void> {
    const entry = this.entry(id)
    try {
      const state = await this.calls.get(id)
      if (this.entries.get(id) !== entry) return
      if (state.revision >= entry.state.revision) entry.state = { ...state, value: this.snapshot(state.value) }
      entry.loaded = true
      if (entry.desired === undefined || equal(entry.desired, entry.state.value)) {
        entry.desired = undefined; entry.blocked = false; entry.status = 'saved'; this.emit(entry)
      } else { entry.blocked = true; entry.status = 'conflict' }
    } catch { entry.status = 'unsaved'; entry.blocked = true }
    this.changed()
  }
  refresh(): void { for (const id of this.entries.keys()) void this.read(id) }
  retain(ids: string[]): void {
    const keep = new Set(ids)
    this.retained = keep
    for (const [id, entry] of this.entries) if (!keep.has(id) && !entry.listeners.size) this.entries.delete(id)
  }
  disconnected(): void {
    for (const entry of this.entries.values()) {
      if (entry.desired !== undefined) { entry.blocked = true; entry.status = 'unsaved' }
    }
    this.changed()
  }
}
