// The host owns the drafts: compare-and-set and an atomic write come before the confirmation.
// Each chat has its own file: an edit writes only that chat, never the others.
import { readNotice, ReturnMarker, type DraftNotice, type DraftReturn } from './draft-recovery.js'
import { TOO_LARGE, value } from './draft-value.js'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { retryHeld } from '@kamin/bridge-client/node'
import { replaceFile, syncParent } from './state-writer.js'
import { draftTransaction, DraftManifests, encodeDraft } from './draft-files.js'
import { DraftMoves, DraftSizes, isActive, removeUnusedManifests, setAside } from './draft-files.js'
import { emptyDraft, MAX_DRAFT_BYTES, type WorkspaceDraft, type WorkspaceDraftState, type WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import { sameDraft } from './kept-message.js'
import { workspaceScope } from './workspace-credentials.js'
import { isRecord } from '@kamin/bridge-contracts/is-record'

const MAX_STORE = 32 * 1024 * 1024
const idValid = (id: string) => /^[\w-]{1,128}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id)

type StoredDraft = Pick<WorkspaceDraftState, 'revision' | 'value'> & { returned?: ReturnMarker; notice?: DraftNotice }

export class WorkspaceDrafts {
  private readonly legacy: string
  private legacyPresent: boolean
  private readonly scope: string
  private readonly manifests: string
  readonly directory: string
  private readonly files: DraftManifests
  private readonly writing = new Map<string, Promise<unknown>>()
  private states: Record<string, StoredDraft> = Object.create(null)
  private sizes = new DraftSizes()
  private moves: DraftMoves
  private pending = new Map<string, string>()
  /** Notices of drafts on their way here: each is stored with its draft, in one write. */
  private readonly arriving = new Map<string, DraftNotice>()
  constructor(storage: string, root: string, server: string, token: string) {
    this.legacy = path.join(storage, 'workspace-drafts.json')
    this.scope = workspaceScope(root, server, token)
    this.manifests = path.join(storage, 'workspace-draft-manifests', this.scope)
    this.directory = path.join(storage, 'workspace-drafts', this.scope)
    this.files = new DraftManifests(this.manifests)
    this.moves = new DraftMoves(this.directory)
    this.legacyPresent = fs.existsSync(this.legacy)
    const loaded = new Map<string, WorkspaceDraft['attachments']>()
    const readManifest = (hash: unknown): WorkspaceDraft['attachments'] => {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid draft manifest')
      let attachments = loaded.get(hash)
      if (!attachments) {
        const file = path.join(this.manifests, hash + '.json')
        if (fs.statSync(file).size > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
        const json = fs.readFileSync(file, 'utf8')
        if (createHash('sha256').update(json).digest('hex') !== hash) throw new Error('Invalid draft manifest digest')
        attachments = value({ text: '', attachments: JSON.parse(json) }).attachments
        loaded.set(hash, attachments)
        this.files.persisted.add(hash)
      }
      return attachments
    }
    const accept = (id: string, state: Record<string, unknown>, version: number, physical: number) => {
      if (!idValid(id) || !Number.isSafeInteger(state.revision) || (state.revision as number) < 1) throw new Error('Invalid draft revision')
      let draft: WorkspaceDraft
      if (version === 1) draft = value(state.value)
      else {
        if (typeof state.text !== 'string' || Buffer.byteLength(state.text) > MAX_DRAFT_BYTES) throw new Error('Invalid workspace draft')
        let attachments: WorkspaceDraft['attachments'] = []
        try { attachments = readManifest(state.manifest) }
        catch (error) { console.warn('[bridge] The attachments of a saved draft could not be read; its text is kept', error) }
        draft = { text: state.text, attachments }
      }
      const size = this.bytes(draft)
      if (size > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
      this.states[id] = { revision: state.revision as number, value: draft, returned: ReturnMarker.read(state.returned), notice: readNotice(state.notice) }
      this.sizes.set(id, { bytes: isActive(draft) ? size + 128 : 0, physical })
    }
    if (this.legacyPresent) {
      if (fs.statSync(this.legacy).size > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
      const saved: unknown = JSON.parse(fs.readFileSync(this.legacy, 'utf8'))
      if (!isRecord(saved) || ![1, 2].includes(saved.version as number) || typeof saved.scope !== 'string') throw new Error('Invalid workspace draft store')
      this.legacyPresent = saved.scope === this.scope
      if (this.legacyPresent) {
        if (!isRecord(saved.states) || Object.keys(saved.states).length > 128) throw new Error('Invalid workspace draft sessions')
        for (const [id, state] of Object.entries(saved.states)) {
          if (!isRecord(state)) throw new Error('Invalid draft revision')
          accept(id, state, saved.version as number, 0)
        }
      }
    }
    // A chat file is newer than the legacy store (an interrupted migration).
    const files = fs.existsSync(this.directory) ? fs.readdirSync(this.directory).filter(name => name.endsWith('.json')) : []
    let damaged = false
    for (const name of files) {
      const file = path.join(this.directory, name)
      try {
        const physical = fs.statSync(file).size
        if (physical > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
        const saved: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!isRecord(saved) || saved.version !== 3 || typeof saved.id !== 'string' || this.fileName(saved.id) !== name) throw new Error('Invalid workspace draft store')
        accept(saved.id, saved, 3, physical)
      } catch (error) { damaged = true; setAside(file, error) }
    }
    if (!damaged) removeUnusedManifests(this.manifests, this.directory, new Set(loaded.keys()))
    const report = (e: unknown) => console.warn('[bridge] Could not finish a draft transfer', e)
    this.moves.recover(idValid, id => this.states[id]?.revision ?? 0, (from, to) => {
      this.pending.set(to, from)
      void this.move(from, to).catch(report)
    }, id => {
      this.forget(id)
      void this.run([id], async () => { await this.drop(id); await this.moves.finish(id) }).catch(report)
    })
    this.sizes.check()
  }
  private fileName(id: string): string { return createHash('sha256').update(id).digest('hex') + '.json' }
  get(id: string): WorkspaceDraftState {
    if (!idValid(id)) throw new Error('Invalid draft session')
    const state = this.states[this.pending.get(id) ?? id]
    // Attachment fields are validated primitives. Copy the mutable containers
    // without duplicating every image string on each IPC read.
    return state ? { revision: state.revision, manifest: this.files.get(state.value.attachments).hash,
      value: { text: state.value.text, attachments: state.value.attachments.map(item => ({ ...item })) } }
      : { revision: 0, value: emptyDraft(), manifest: this.files.get([]).hash }
  }
  returned(id: string) { return this.states[this.pending.get(id) ?? id]?.returned }
  notice(id: string) { return this.states[this.pending.get(id) ?? id]?.notice }
  /** The draft that comes next to `id` is a recovered one. */
  expect(id: string, notice: DraftNotice) { this.arriving.set(id, notice) }
  /** The person has read the notice. */
  async dismiss(id: string) {
    await this.edit(id, async key => {
      const state = this.states[key]
      if (state?.notice) await this.save(key, { ...state, notice: undefined })
      return {}
    })
  }
  /** `beside`: messages that leave this draft for a card of their own. `saved` hears of the revision before a reader. */
  async update(id: string, revision: unknown, input: unknown, batch?: DraftReturn,
    { beside = [], saved }: { beside?: readonly string[]; saved?: (before: number, after: number) => void } = {}) {
    if (!idValid(id)) throw new Error('Invalid draft session')
    if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new Error('Invalid draft revision')
    if (!isRecord(input) || typeof input.text !== 'string' ||
        Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
    const text = input.text
    if (Buffer.byteLength(text) > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
    const items = 'attachments' in input ? value({ text: '', attachments: input.attachments }, false).attachments : undefined
    const returned = batch && { kind: batch.kind, ids: [...batch.ids] }
    return this.edit(id, async key => {
      const before = this.states[key] ?? { revision: 0, value: emptyDraft() }
      const next = { text, attachments: items ?? before.value.attachments }
      const manifest = await this.files.prepare(next.attachments)
      if (Math.max(Buffer.byteLength(text), items ? Buffer.byteLength('{"text":"","attachments":}') : 0) + manifest.bytes > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
      if (revision !== before.revision) return { accepted: false, state: this.wire(before, true) }
      if (before.revision >= Number.MAX_SAFE_INTEGER) throw new Error('Draft revision exhausted')
      const state = { revision: before.revision + 1, value: next, returned: returned ? ReturnMarker.from(returned, before.returned) : beside.length ? before.returned?.without(beside) : before.returned,
        notice: isActive(next) ? this.arriving.get(key) ?? before.notice : undefined }
      await this.save(key, state, undefined, () => saved?.(before.revision, state.revision))
      this.arriving.delete(key)
      return { accepted: true, state: this.wire(state, items !== undefined) }
    })
  }
  private async edit<T extends object>(id: string, write: (key: string) => Promise<T>): Promise<T> {
    for (;;) {
      const owner = this.pending.get(id) ?? id
      const result = await this.run([id, owner], async () => {
        const key = this.pending.get(id) ?? id
        return key === id || key === owner ? write(key) : undefined
      })
      if (result) return result
      // A move changed ownership. Release both positions before joining the new queues.
    }
  }
  private bytes(draft: WorkspaceDraft): number {
    return Buffer.byteLength(draft.text) + this.files.get(draft.attachments).bytes
  }
  busy(id: string) { return this.writing.get(id) }
  private path(id: string) { return path.join(this.directory, this.fileName(id)) }
  private run<T>(ids: string[], action: () => Promise<T>): Promise<T> {
    const files = ids.map(id => this.path(id))
    if (this.legacyPresent) files.push(this.legacy)
    const job = draftTransaction(files, async () => {
      if (this.legacyPresent) await this.migrate()
      return action()
    })
    const clear = () => { for (const id of ids) if (this.busy(id) === job) this.writing.delete(id) }
    for (const id of ids) this.writing.set(id, job)
    void job.then(clear, clear)
    return job
  }
  private wire(state: Pick<WorkspaceDraftState, 'revision' | 'value'>, includeAttachments: boolean): WorkspaceDraftWireState {
    return { revision: state.revision, manifest: this.files.get(state.value.attachments).hash,
      value: { text: state.value.text, ...(includeAttachments ? { attachments: state.value.attachments } : {}) } }
  }
  async prune(ids: string[]) {
    const keep = new Set([...ids, ...this.pending.values(), ...this.pending.keys()])
    const known = new Set([...Object.keys(this.states), ...this.writing.keys()])
    await Promise.all([...known].filter(id => !keep.has(id)).map(id => this.run([id], async () => {
      if (this.states[id] && !this.pending.has(id) && ![...this.pending.values()].includes(id)) await this.drop(id)
    })))
  }
  /** A move keeps the revision unless both names have drafts. Then the
   * new revision supersedes both, and what was written in either stays. */
  async move(from: string, to: string) {
    if (!idValid(from) || !idValid(to)) throw new Error('Invalid draft session')
    const expected = this.arriving.get(to)
    const arriving = this.arriving.get(from)
    if (arriving && this.arriving.delete(from)) this.arriving.set(to, arriving)
    if (from === to || (!this.states[from] && !this.busy(from))) return
    this.pending.set(to, from)
    return this.run([from, to], () => this.transfer(from, to, expected))
  }
  private async transfer(from: string, to: string, expected?: DraftNotice) {
    const source = this.states[from]
    if (!source) { this.pending.delete(to); return }
    const target = this.states[to]
    const typed = isActive(source.value)
    const state: StoredDraft = target
      ? { revision: Math.max(source.revision, target.revision) + 1, value: await this.joined(target.value, source.value),
        returned: source.returned ?? target.returned, notice: (typed ? source : target).notice }
      : { ...source, notice: expected ?? source.notice }
    if (!Number.isSafeInteger(state.revision)) throw new Error('Draft revision exhausted')
    await this.moves.begin(from, to, state.revision)
    await this.save(to, state, from)
    this.pending.delete(to)
    await this.drop(from)
    await this.moves.finish(from)
    if (expected && this.arriving.get(to) === expected) this.arriving.delete(to)
    return target || expected ? this.wire(state, true) : undefined
  }
  private async joined(before: WorkspaceDraft, typed: WorkspaceDraft): Promise<WorkspaceDraft> {
    if (!isActive(before) || sameDraft(before, typed)) return typed
    if (!isActive(typed)) return before
    const next = { text: [before.text, typed.text].filter(Boolean).join('\n'), attachments: [...before.attachments, ...typed.attachments] }
    await this.files.prepare(next.attachments)
    // Both stay where they are, and the typed one is shown.
    if (this.bytes(next) > MAX_DRAFT_BYTES) throw new Error(TOO_LARGE)
    return next
  }
  private forget(id: string) { delete this.states[id]; this.sizes.delete(id) }
  private async drop(id: string) {
    const file = this.path(id)
    await retryHeld(() => fs.promises.rm(file, { force: true }))
    this.forget(id)
    await syncParent(file)
  }
  private async save(id: string, state: StoredDraft, from?: string, saved?: () => void) {
    const { revision, value: draft } = state
    const manifest = this.files.get(draft.attachments).hash
    const data = await encodeDraft({ version: 3, id, returned: state.returned?.toJSON(), notice: state.notice, revision, text: draft.text, manifest })
    const finish = this.sizes.reserve(id, { bytes: isActive(draft) ? this.bytes(draft) + 128 : 0, physical: data.bytes }, from)
    try {
      await this.files.write(draft.attachments)
      await fs.promises.mkdir(this.directory, { recursive: true, mode: 0o700 })
      await replaceFile(this.path(id), data.json)
      this.states[id] = state; saved?.()
      finish(true)
    } catch (error) { finish(false); throw error }
  }
  private async migrate() {
    for (const [id, state] of Object.entries(this.states)) await this.save(id, state)
    await retryHeld(() => fs.promises.rm(this.legacy, { force: true }))
    await syncParent(this.legacy)
    this.legacyPresent = false
  }
}
