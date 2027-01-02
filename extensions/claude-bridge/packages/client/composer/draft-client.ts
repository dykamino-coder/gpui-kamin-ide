// Compare-and-set client of drafts: a write without a confirmation is never replayed blindly, the draft is read first.
import { copyDraft, draftSnapshots, equal, equalAttachments } from './draft-copy.js'
import { disconnectDraft, showKept, choosing, recoverChoice, rememberChoice, type DraftChoices, newDraftEntry, besideReturned, returnedSince, typedOver, vacant, type DraftEntry, type DraftStatus } from './draft-entry.js'
import { DraftRetries, goesOn, landed, noteWrite } from './draft-retry.js'
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftUpdate, type WorkspaceDraftWireReply, type WorkspaceDraftState, type WorkspaceDraftWireState } from './draft.js'
export type { DraftStatus } from './draft-entry.js'
export interface WorkspaceDraftCalls {
  get(id: string): Promise<WorkspaceDraftState>
  /** `over`: the value was typed over this revision, and only returned messages were written since. */
  update(id: string, revision: number, value: WorkspaceDraftUpdate, over?: number): Promise<WorkspaceDraftWireReply>
}

export class WorkspaceDraftClient {
  private entries = new Map<string, DraftEntry>()
  private retained: Set<string> | undefined
  private readonly snapshot = draftSnapshots()
  private readonly retries = new DraftRetries((id, entry) => { if (this.entries.get(id) === entry) void this.read(id) })
  constructor(private calls: WorkspaceDraftCalls, private changed: () => void = () => {}, private choices?: DraftChoices) {}
  private entry(id: string): DraftEntry {
    let entry = this.entries.get(id)
    if (!entry) {
      entry = newDraftEntry()
      this.entries.set(id, entry)
    }
    return entry
  }
  ready(id: string): boolean { return this.entries.get(id)?.loaded ?? false }
  status(id: string): DraftStatus { return this.entry(id).status }
  watch(id: string, apply: (value: WorkspaceDraft) => void): () => void {
    const entry = this.entry(id)
    entry.listeners.add(apply)
    showKept(id, entry, this.choices)
    if (entry.loaded || entry.desired) apply(this.snapshot(entry.desired ?? entry.state.value))
    if (!entry.loaded) void this.read(id)
    return () => {
      entry.listeners.delete(apply)
      if (this.retained && !this.retained.has(id) && !entry.listeners.size) this.entries.delete(id)
    }
  }
  private emit(entry: DraftEntry): void {
    for (const listener of entry.listeners) listener(this.snapshot(entry.state.value))
  }
  private told(id: string, entry: DraftEntry): void {
    this.retries.settle(entry)
    rememberChoice(id, entry, this.choices)
    this.changed()
  }
  /** What this page kept over a reload: a choice waits for the person, unsaved text is saved. */
  private recover(id: string, entry: DraftEntry): boolean {
    const found = recoverChoice(id, entry, this.choices)
    if (found) void this.pump(id, entry)
    return found
  }
  observe(id: string, incoming: WorkspaceDraftWireState): void {
    // Told of an open chat before its input is: what an earlier page kept of it is met by a full read.
    const entry = this.entries.get(id) ?? (this.retained?.has(id) && !this.choices?.read(id) ? this.entry(id) : undefined)
    if (!entry || incoming.revision <= entry.state.revision) return
    entry.seen = Math.max(entry.seen, incoming.revision)
    const attachments = incoming.value.attachments ??
      (incoming.manifest !== undefined && incoming.manifest === entry.state.manifest ? entry.state.value.attachments : undefined)
    if (!attachments) { entry.reading = undefined; void this.read(id); return }
    const state: WorkspaceDraftState = { ...incoming, value: this.snapshot({ text: incoming.value.text, attachments }) }
    const own = landed(entry, state), base = typedOver(entry)
    if (own) state.value.attachments = own.value.attachments
    entry.state = state
    if (this.recover(id, entry)) { this.told(id, entry); return }
    entry.loaded = true
    if (entry.desired === undefined) { this.emit(entry); entry.status = 'saved'; entry.over = undefined }
    else if (!own && (choosing(entry) || !vacant(state.value))) {
      // Only this page's clear after Send is unsaved: the host refuses it by its revision.
      if (!choosing(entry) && vacant(entry.desired)) { this.take(id, entry, returnedSince(base, incoming) ?? state.value); return }
      const joined = besideReturned(entry, base, incoming)
      if (joined) { this.take(id, entry, joined.value, joined.over); return }
      Object.assign(entry, { blocked: true, status: 'conflict', over: undefined })
    } else entry.over = undefined
    this.told(id, entry)
  }
  /** The input shows `value` from now on; it is saved unless the host already holds it.
   *  A save still on its way was made against an older revision: its answer no longer counts. */
  private take(id: string, entry: DraftEntry, value: WorkspaceDraft, over?: DraftEntry['over']): void {
    const held = equal(value, entry.state.value)
    Object.assign(entry, { over: held ? undefined : over, blocked: false, flight: undefined, serial: entry.serial + 1,
      desired: held ? undefined : value, status: held ? 'saved' : 'saving' })
    for (const listener of entry.listeners) listener(copyDraft(value))
    this.told(id, entry); void this.pump(id, entry)
  }
  save(id: string, value: WorkspaceDraft): void {
    const entry = this.entry(id)
    value = this.snapshot(value)
    if (entry.desired !== undefined && equal(value, entry.desired)) return
    if (entry.loaded && entry.desired === undefined && equal(value, entry.state.value)) return
    entry.desired = value
    entry.serial++
    if (!entry.blocked && !entry.failures) entry.status = 'saving'
    this.told(id, entry)
    this.retries.edited(id, entry)
    if (!entry.loaded && !entry.blocked) void this.read(id)
    else void this.pump(id, entry)
  }
  /** A live action in this browser, including a delivery refusal it received. */
  async edit(id: string, change: (value: WorkspaceDraft) => WorkspaceDraft): Promise<void> {
    const entry = this.entry(id)
    if (!entry.loaded) await this.read(id)
    if (this.entries.get(id) !== entry) return
    const value = change(copyDraft(entry.desired ?? entry.state.value))
    this.save(id, value)
    for (const listener of entry.listeners) listener(copyDraft(value))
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
      if (equal(entry.state.value, value)) { this.emit(entry); return true }
      if (state.value.text || state.value.attachments.length) { this.emit(entry); return false }
      entry.flight = { base: state.revision, value }
      const result = await this.calls.update(id, state.revision, value)
      if (this.entries.get(id) !== entry || entry.flight?.value !== value) return false
      this.observe(id, result.state)
      return result.accepted && entry.state.revision >= result.state.revision && equal(entry.state.value, value)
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
    if (!entry.loaded || entry.status !== 'conflict') return
    this.take(id, entry, (keepLocal ? entry.desired : undefined) ?? this.snapshot(entry.state.value))
  }
  private async pump(id: string, entry: DraftEntry): Promise<void> {
    if (this.entries.get(id) !== entry || !entry.loaded || entry.flight || entry.blocked || entry.desired === undefined) return
    const serial = entry.serial
    const over = entry.over?.base
    const flight = { base: entry.state.revision, value: entry.desired, over }
    entry.flight = flight
    noteWrite(entry, flight)
    try {
      const patch: WorkspaceDraftUpdate = { text: flight.value.text }
      if (over !== undefined || !equalAttachments(flight.value.attachments, entry.state.value.attachments)) patch.attachments = flight.value.attachments
      const result = await this.calls.update(id, flight.base, patch, over)
      if (this.entries.get(id) !== entry || entry.flight !== flight) return
      this.observe(id, result.state)
      if (entry.flight !== flight) return
      // An unknown attachment manifest starts a full read in observe().
      // Until that read confirms the draft, keep local typing and don't
      // send another patch against the previous revision.
      if (entry.state.revision < result.state.revision) { this.retries.failed(id, entry); return }
      const settled = equal(entry.desired, entry.state.value)
      const holds = result.accepted || settled || equal(entry.state.value, flight.value) || !!landed(entry, entry.state)
      // A return announced before this reply keeps its offer. A vacant revision
      // leaves newer typing queued for the next compare-and-set in finally.
      if (!holds && (entry.blocked || !vacant(entry.state.value))) {
        entry.blocked = true
        entry.status = 'conflict'
      } else if (!entry.blocked && (settled || (result.accepted && serial === entry.serial))) {
        entry.desired = undefined
        entry.status = 'saved'
        if (!settled) this.emit(entry)
      }
    } catch {
      if (this.entries.get(id) === entry && entry.flight === flight && !choosing(entry)) this.retries.failed(id, entry)
    } finally {
      if (this.entries.get(id) === entry && entry.flight === flight) {
        entry.flight = undefined; this.told(id, entry)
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
  private async load(id: string, entry: DraftEntry, current: () => boolean): Promise<void> {
    const revision = entry.state.revision
    try {
      const state = await this.calls.get(id)
      if (!current()) return
      // An ordinary read may have started before a keystroke. Only an
      // advanced host revision can invalidate the outstanding write.
      if (entry.flight) { this.observe(id, state); return }
      // Nobody wrote the draft since this page held it: text typed offline goes on from that revision.
      const untouched = goesOn(entry, { ...state, value: this.snapshot(state.value) })
      const base = entry.loaded ? typedOver(entry) : -1
      if (state.revision >= entry.state.revision) entry.state = { ...state, value: this.snapshot(state.value) }
      if (this.recover(id, entry)) return
      if (choosing(entry) && (!entry.desired || !equal(entry.desired, entry.state.value))) return
      // Only the first read of a pristine draft may send edits typed during loading.
      // Reconnects and changed revisions still require explicit reconciliation.
      const initial = !entry.loaded && !choosing(entry) && entry.state.revision === 0 && equal(entry.state.value, emptyDraft())
      entry.loaded = true
      if (entry.desired === undefined || equal(entry.desired, entry.state.value) || (vacant(entry.desired) && !untouched)) {
        Object.assign(entry, { desired: undefined, over: undefined, blocked: false, status: 'saved' }); this.emit(entry)
      } else if (initial || (untouched && entry.status === 'unsaved')) {
        entry.blocked = false
        if (!entry.failures) entry.status = 'saving'
        void this.pump(id, entry)
      } else {
        const joined = besideReturned(entry, base, state)
        if (joined) { this.take(id, entry, joined.value, joined.over); return }
        Object.assign(entry, { blocked: true, status: 'conflict', over: undefined })
      }
    } catch {
      if (current() && !entry.flight && !choosing(entry) && entry.state.revision === revision) this.retries.failed(id, entry)
    } finally {
      if (current()) { entry.reading = undefined; this.told(id, entry) }
    }
  }
  refresh(id?: string): void {
    if (id !== undefined) { if (this.entries.has(id)) void this.read(id); return }
    this.retries.away = false
    for (const key of this.entries.keys()) void this.read(key)
  }
  retain(ids: string[]): ReadonlySet<string> {
    const keep = new Set(ids)
    this.retained = keep
    for (const [id, entry] of this.entries) if (!keep.has(id) && !entry.listeners.size) this.entries.delete(id)
    return keep
  }
  dispose(): void {
    for (const entry of this.entries.values()) { entry.listeners.clear(); entry.flight = undefined; this.retries.stop(entry) }
    this.entries.clear(); this.retained = undefined
  }
  /** The page may end at once: what is not saved yet waits for the next page of it. */
  leaving(): void { for (const [id, entry] of this.entries) if (entry.desired) rememberChoice(id, entry, this.choices) }
  disconnected(): void {
    this.retries.away = true
    for (const [id, entry] of this.entries) { disconnectDraft(entry); rememberChoice(id, entry, this.choices) }
    this.changed()
  }
}
