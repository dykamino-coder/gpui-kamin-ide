// CAS-клиент черновиков: неподтверждённые записи не воспроизводятся после reconnect.
import { returnInto, withReturned } from '@kamin/bridge-submissions'
import { canRestorePreview } from './upload-reference'
import { sentAttachment, emptyDraft, type WorkspaceDraft, type WorkspaceDraftUpdate, type WorkspaceDraftWireReply, type WorkspaceDraftState, type WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
/** `returned`: a refused message came back while this page held newer unsaved text. */
export type DraftStatus = 'loading' | 'saved' | 'saving' | 'conflict' | 'unsaved' | 'returned'
interface Entry {
  state: WorkspaceDraftState; loaded: boolean; desired?: WorkspaceDraft; serial: number
  flight?: { base: number; value: WorkspaceDraft }; blocked: boolean; status: DraftStatus; returned?: WorkspaceDraft
  reading?: { promise: Promise<void> }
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
/** An empty draft (the host clears it with the message it accepted) holds nothing to conflict with. */
const vacant = (value: WorkspaceDraft) => !value.text && !value.attachments.length

export class WorkspaceDraftClient {
  private entries = new Map<string, Entry>()
  private retained?: Set<string>
  private manifests = new WeakMap<WorkspaceDraft['attachments'], WorkspaceDraft['attachments']>()
  constructor(private calls: Calls, private changed: () => void = () => {}) {}
  private snapshot(value: WorkspaceDraft): WorkspaceDraft {
    let attachments = this.manifests.get(value.attachments)
    if (!attachments) {
      // Uploaded images already have a verified client copy. Keep large base64
      // previews out of the draft budget and the cross-view update.
      attachments = value.attachments.map(item => Object.freeze(canRestorePreview(item) ? sentAttachment(item) : { ...item }))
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
    if (!attachments) { entry.reading = undefined; void this.read(id); return }
    const state: WorkspaceDraftState = { ...incoming, value: this.snapshot({ text: incoming.value.text, attachments }) }
    const own = entry.flight && state.revision === entry.flight.base + 1 && equal(state.value, entry.flight.value)
    if (own) state.value.attachments = entry.flight!.value.attachments
    entry.state = state
    entry.loaded = true
    if (entry.desired === undefined) { this.emit(entry); entry.status = 'saved' }
    else if (!own && (entry.blocked || !vacant(state.value))) {
      // The host put a refused message back before this page's newer text reached it (no
      // other page wrote the draft); returns that follow each other keep their order.
      const prior = entry.status === 'returned' ? entry.returned : undefined
      entry.returned = !incoming.returned || entry.status === 'conflict' ? undefined : !prior ? incoming.returned
        : withReturned(prior, incoming.returned, { text: prior.text, attachments: prior.attachments.length }).draft
      entry.blocked = true
      entry.status = entry.returned ? 'returned' : 'conflict'
    }
    this.changed()
  }
  /** The refused message that came back while this page held newer text. */
  returnedMessage(id: string): WorkspaceDraft | undefined { return this.entries.get(id)?.returned }
  /** `putBack`: the message goes in front of the typed text (the shared return rule, as when
   *  the person takes a message back), else it is dropped; the typed text stays either way. */
  settleReturned(id: string, putBack: boolean): void {
    const entry = this.entries.get(id)
    if (!entry?.returned || entry.status !== 'returned' || entry.desired === undefined || entry.flight) return
    const next = putBack ? returnInto(entry.desired, entry.returned, undefined, true) : undefined
    const value = this.snapshot(next?.verdict === 'put' ? next.draft : entry.desired)
    Object.assign(entry, { returned: undefined, blocked: false, desired: value, status: 'saving', serial: entry.serial + 1 })
    for (const listener of entry.listeners) listener(structuredClone(value))
    this.changed()
    void this.pump(id, entry)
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
    if (this.entries.get(id) !== entry) return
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
      if (this.entries.get(id) !== entry || entry.flight?.value !== value) return false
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
    entry.returned = undefined
    if (!keepLocal) { entry.desired = undefined; entry.status = 'saved'; this.emit(entry) }
    else { entry.status = 'saving'; void this.pump(id, entry) }
    this.changed()
  }
  private async pump(id: string, entry: Entry): Promise<void> {
    if (this.entries.get(id) !== entry || !entry.loaded || entry.flight || entry.blocked || entry.desired === undefined) return
    const serial = entry.serial
    const flight = { base: entry.state.revision, value: entry.desired }
    entry.flight = flight
    try {
      const patch: WorkspaceDraftUpdate = { text: flight.value.text }
      if (!equalAttachments(flight.value.attachments, entry.state.value.attachments)) patch.attachments = flight.value.attachments
      const result = await this.calls.update(id, flight.base, patch)
      if (this.entries.get(id) !== entry || entry.flight !== flight) return
      this.observe(id, result.state)
      // An unknown attachment manifest starts a full read in observe().
      // Until that read confirms the draft, keep local typing and don't
      // send another patch against the previous revision.
      if (entry.state.revision < result.state.revision) {
        entry.blocked = true; entry.status = 'unsaved'
        return
      }
      const settled = equal(entry.desired, entry.state.value)
      const holds = result.accepted || settled || equal(entry.state.value, flight.value)
      // Refused over another text: a conflict (a return announced before this reply keeps its offer).
      if (!holds && (entry.blocked || !vacant(entry.state.value))) {
        entry.blocked = true; if (entry.status !== 'returned') entry.status = 'conflict'
      } else if (!entry.blocked && (settled || result.accepted && serial === entry.serial)) {
        entry.desired = undefined; entry.status = 'saved'
        // The host cleared the draft after it took this value: the page shows that too.
        if (!settled) this.emit(entry)
      }
    } catch {
      if (entry.flight === flight) { entry.blocked = true; entry.status = 'unsaved' }
    } finally {
      if (entry.flight === flight) {
        entry.flight = undefined
        this.changed()
        if (!entry.blocked && entry.desired !== undefined) void this.pump(id, entry)
      }
    }
  }
  private read(id: string): Promise<void> {
    const entry = this.entry(id)
    if (entry.reading) return entry.reading.promise
    const request = { promise: Promise.resolve() }
    entry.reading = request
    request.promise = this.load(id, entry, () => this.entries.get(id) === entry && entry.reading === request)
    return request.promise
  }
  private async load(id: string, entry: Entry, current: () => boolean): Promise<void> {
    const revision = entry.state.revision
    try {
      const state = await this.calls.get(id)
      if (!current()) return
      // An ordinary read may have started before a keystroke. Only an
      // advanced host revision can invalidate the outstanding write.
      if (entry.flight) { this.observe(id, state); return }
      if (state.revision >= entry.state.revision) entry.state = { ...state, value: this.snapshot(state.value) }
      entry.loaded = true
      if (entry.desired === undefined || equal(entry.desired, entry.state.value)) {
        entry.desired = undefined; entry.blocked = false; entry.status = 'saved'; this.emit(entry)
      } else { entry.blocked = true; entry.status = 'conflict' }
    } catch {
      if (current() && !entry.flight && entry.state.revision === revision) {
        entry.status = 'unsaved'
        entry.blocked = true
      }
    } finally {
      if (current()) { entry.reading = undefined; this.changed() }
    }
  }
  refresh(id?: string): void {
    if (id !== undefined) { if (this.entries.has(id)) void this.read(id); return }
    for (const key of this.entries.keys()) void this.read(key)
  }
  retain(ids: string[]): ReadonlySet<string> {
    const keep = new Set(ids)
    this.retained = keep
    for (const [id, entry] of this.entries) if (!keep.has(id) && !entry.listeners.size) this.entries.delete(id)
    return keep
  }
  disconnected(): void {
    for (const entry of this.entries.values()) {
      // A later connection reconciles by reading. Never resend an uncertain write.
      entry.serial++
      entry.reading = undefined
      entry.flight = undefined
      if (entry.desired !== undefined) { entry.blocked = true; entry.status = 'unsaved' }
    }
    this.changed()
  }
}
