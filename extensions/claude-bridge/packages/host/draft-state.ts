// The host owns the drafts: compare-and-set and an atomic write come before the confirmation.
// Each chat has its own file: an edit writes only that chat, never the others.
import { ReturnMarker, type DraftReturn } from './draft-recovery.js'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { replaceState, syncDirectory } from './atomic-state.js'
import { removeUnusedManifests, setAside } from './draft-files.js'
import { emptyDraft, MAX_DRAFT_BYTES, validAttachment, type WorkspaceDraft, type WorkspaceDraftState, type WorkspaceDraftWireState } from '@kamin/bridge-contracts/workspace-draft'
import { workspaceScope } from './workspace-credentials.js'

const MAX_DRAFT = MAX_DRAFT_BYTES
const MAX_STORE = 32 * 1024 * 1024
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const idValid = (id: string) => /^[\w-]{1,128}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id)

function value(input: unknown): WorkspaceDraft {
  if (!object(input) || typeof input.text !== 'string' || Buffer.byteLength(input.text) > MAX_DRAFT_BYTES ||
      !Array.isArray(input.attachments) || input.attachments.length > 32 ||
      Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
  const attachments = input.attachments.map(item => {
    // The library's attachment contract, plus what the store bounds.
    if (!object(item) || !validAttachment(item) || ![item.path, item.name, item.ext].every(field => field.length <= 4096) ||
        Object.keys(item).some(key => !['path', 'name', 'ext', 'dataUri'].includes(key))) throw new Error('Invalid draft attachment')
    return { path: item.path, name: item.name, ext: item.ext, ...(item.dataUri === undefined ? {} : { dataUri: item.dataUri }) }
  }) as WorkspaceDraft['attachments']
  const draft: WorkspaceDraft = { text: input.text, attachments }
  if (Buffer.byteLength(JSON.stringify(draft)) > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
  return draft
}

type StoredDraft = WorkspaceDraftState & { returned?: ReturnMarker }

export class WorkspaceDrafts {
  /** The single-file store of earlier versions; read once, removed by the first write. */
  private readonly legacy: string
  private legacyPresent: boolean
  private readonly scope: string
  private readonly manifests: string
  /** One `<sha256(id)>.json` per chat. */
  readonly directory: string
  private readonly encoded = new WeakMap<WorkspaceDraft['attachments'], { hash: string; json?: string; bytes: number }>()
  private states: Record<string, StoredDraft> = Object.create(null)
  /** Logical size (text and manifest) and file size of each chat's draft. */
  private sizes = new Map<string, { bytes: number; physical: number }>()
  private readonly persisted = new Set<string>()
  constructor(storage: string, root: string, server: string, token: string) {
    this.legacy = path.join(storage, 'workspace-drafts.json')
    this.scope = workspaceScope(root, server, token)
    this.manifests = path.join(storage, 'workspace-draft-manifests', this.scope)
    this.directory = path.join(storage, 'workspace-drafts', this.scope)
    this.legacyPresent = fs.existsSync(this.legacy)
    const loaded = new Map<string, WorkspaceDraft['attachments']>()
    const readManifest = (hash: unknown): WorkspaceDraft['attachments'] => {
      if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid draft manifest')
      let attachments = loaded.get(hash)
      if (!attachments) {
        const file = path.join(this.manifests, hash + '.json')
        if (fs.statSync(file).size > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
        const json = fs.readFileSync(file, 'utf8')
        if (createHash('sha256').update(json).digest('hex') !== hash) throw new Error('Invalid draft manifest digest')
        attachments = value({ text: '', attachments: JSON.parse(json) }).attachments
        loaded.set(hash, attachments)
        this.persisted.add(hash)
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
      if (size > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
      this.states[id] = { revision: state.revision as number, value: draft, returned: ReturnMarker.read(state.returned) }
      this.sizes.set(id, { bytes: size + 128, physical })
    }
    if (this.legacyPresent) {
      if (fs.statSync(this.legacy).size > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
      const saved: unknown = JSON.parse(fs.readFileSync(this.legacy, 'utf8'))
      if (!object(saved) || ![1, 2].includes(saved.version as number) || typeof saved.scope !== 'string') throw new Error('Invalid workspace draft store')
      this.legacyPresent = saved.scope === this.scope
      if (this.legacyPresent) {
        if (!object(saved.states) || Object.keys(saved.states).length > 128) throw new Error('Invalid workspace draft sessions')
        for (const [id, state] of Object.entries(saved.states)) {
          if (!object(state)) throw new Error('Invalid draft revision')
          accept(id, state, saved.version as number, 0)
        }
      }
    }
    // A chat file is newer than the legacy store (an interrupted migration).
    const files = fs.existsSync(this.directory) ? fs.readdirSync(this.directory).filter(name => name.endsWith('.json')) : []
    for (const name of files) {
      const file = path.join(this.directory, name)
      try {
        const physical = fs.statSync(file).size
        if (physical > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
        const saved: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!object(saved) || saved.version !== 3 || typeof saved.id !== 'string' || this.fileName(saved.id) !== name) throw new Error('Invalid workspace draft store')
        accept(saved.id, saved, 3, physical)
      } catch (error) { setAside(file, error) }
    }
    removeUnusedManifests(this.manifests, this.directory, new Set(loaded.keys()))
    if (Object.keys(this.states).length > 128) throw new Error('Invalid workspace draft sessions')
    if (this.total('bytes') > MAX_STORE || this.total('physical') > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
  }
  private fileName(id: string): string { return createHash('sha256').update(id).digest('hex') + '.json' }
  private total(kind: 'bytes' | 'physical', except?: string): number {
    let sum = 0
    for (const [id, size] of this.sizes) if (id !== except) sum += size[kind]
    return sum
  }
  get(id: string): WorkspaceDraftState {
    if (!idValid(id)) throw new Error('Invalid draft session')
    const state = this.states[id]
    // Attachment fields are validated primitives. Copy the mutable containers
    // without duplicating every image string on each IPC read.
    return state ? { revision: state.revision, manifest: this.manifest(state.value.attachments).hash,
      value: { text: state.value.text, attachments: state.value.attachments.map(item => ({ ...item })) } }
      : { revision: 0, value: emptyDraft(), manifest: this.manifest([]).hash }
  }
  returned(id: string) { return this.states[id]?.returned }
  update(id: string, revision: unknown, input: unknown, batch?: DraftReturn) {
    if (!idValid(id)) throw new Error('Invalid draft session')
    const before = this.states[id] ?? { revision: 0, value: emptyDraft() }
    if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new Error('Invalid draft revision')
    if (!object(input) || typeof input.text !== 'string' || Buffer.byteLength(input.text) > MAX_DRAFT_BYTES ||
        Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
    const next: WorkspaceDraft = { text: input.text,
      attachments: 'attachments' in input ? value({ text: '', attachments: input.attachments }).attachments : before.value.attachments }
    if (this.bytes(next) > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
    if (revision !== before.revision) return { accepted: false, state: this.wire(before, true) }
    if (before.revision >= Number.MAX_SAFE_INTEGER) throw new Error('Draft revision exhausted')
    const state = { revision: before.revision + 1, value: next, returned: batch ? ReturnMarker.from(batch, before.returned) : before.returned }
    this.save(id, state)
    return { accepted: true, state: this.wire(state, next.attachments !== before.value.attachments) }
  }
  private bytes(draft: WorkspaceDraft): number {
    return Buffer.byteLength(draft.text) + this.manifest(draft.attachments).bytes
  }
  private manifest(attachments: WorkspaceDraft['attachments']) {
    let encoded = this.encoded.get(attachments)
    if (!encoded) {
      const json = JSON.stringify(attachments)
      const hash = createHash('sha256').update(json).digest('hex')
      encoded = { hash, json: this.persisted.has(hash) ? undefined : json, bytes: Buffer.byteLength(json) }
      for (const item of attachments) Object.freeze(item)
      Object.freeze(attachments)
      this.encoded.set(attachments, encoded)
    }
    return encoded
  }
  private wire(state: WorkspaceDraftState, includeAttachments: boolean): WorkspaceDraftWireState {
    return { revision: state.revision, manifest: this.manifest(state.value.attachments).hash,
      value: { text: state.value.text, ...(includeAttachments ? { attachments: state.value.attachments } : {}) } }
  }
  prune(ids: string[]): void {
    const keep = new Set(ids)
    const gone = Object.keys(this.states).filter(id => !keep.has(id))
    if (!gone.length) return
    this.migrate()
    for (const id of gone) this.drop(id)
    syncDirectory(this.directory)
  }
  /** Files `from`'s draft under `to`, a lasting name of the same chat, and
   *  forgets `from`. With nothing under `to` the revision is kept, so a client
   *  holding it saves on. When both exist the typed text wins (else the kept
   *  one) under a revision newer than both: the returned state tells clients. */
  move(from: string, to: string): WorkspaceDraftWireState | undefined {
    if (!idValid(from) || !idValid(to)) throw new Error('Invalid draft session')
    const source = this.states[from]
    if (from === to || !source) return undefined
    const target = this.states[to]
    const typed = source.value.text !== '' || source.value.attachments.length > 0
    const state = target
      ? { revision: Math.max(source.revision, target.revision) + 1, value: typed ? source.value : target.value,
        returned: source.returned ?? target.returned }
      : source
    if (!Number.isSafeInteger(state.revision)) throw new Error('Draft revision exhausted')
    this.save(to, state)
    this.drop(from)
    syncDirectory(this.directory)
    return target ? this.wire(state, true) : undefined
  }
  private drop(id: string): void {
    fs.rmSync(path.join(this.directory, this.fileName(id)), { force: true })
    delete this.states[id]
    this.sizes.delete(id)
  }
  /** Writes one chat's draft; nothing else is rewritten. */
  private save(id: string, state: StoredDraft): void {
    if (!(id in this.states) && Object.keys(this.states).length >= 128) throw new Error('Too many workspace drafts')
    const manifest = this.manifest(state.value.attachments)
    const data = this.record(id, state)
    const size = { bytes: this.bytes(state.value) + 128, physical: Buffer.byteLength(data) }
    if (this.total('bytes', id) + size.bytes > MAX_STORE || this.total('physical', id) + size.physical > MAX_STORE) {
      throw new Error('Workspace draft store exceeds 32 MiB')
    }
    this.writeManifest(state.value, manifest)
    this.migrate()
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    replaceState(path.join(this.directory, this.fileName(id)), data)
    this.states[id] = state
    this.sizes.set(id, size)
  }
  private record(id: string, state: StoredDraft): string {
    return JSON.stringify({ version: 3, id, returned: state.returned, revision: state.revision, text: state.value.text, manifest: this.manifest(state.value.attachments).hash })
  }
  private writeManifest(draft: WorkspaceDraft, manifest: { hash: string; json?: string }): void {
    if (this.persisted.has(manifest.hash)) { manifest.json = undefined; return }
    fs.mkdirSync(this.manifests, { recursive: true, mode: 0o700 })
    const file = path.join(this.manifests, manifest.hash + '.json')
    // A damaged file under this name is written again.
    if (!fs.existsSync(file) || createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== manifest.hash)
      replaceState(file, manifest.json ?? JSON.stringify(draft.attachments))
    this.persisted.add(manifest.hash)
    // Keep identity/digest metadata, not a second retained copy of every preview.
    manifest.json = undefined
  }
  /** Moves the drafts of the single-file store into chat files, then removes it. */
  private migrate(): void {
    if (!this.legacyPresent) return
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    for (const [id, state] of Object.entries(this.states)) {
      this.writeManifest(state.value, this.manifest(state.value.attachments))
      const data = this.record(id, state)
      replaceState(path.join(this.directory, this.fileName(id)), data)
      this.sizes.set(id, { bytes: this.sizes.get(id)!.bytes, physical: Buffer.byteLength(data) })
    }
    fs.rmSync(this.legacy, { force: true })
    syncDirectory(path.dirname(this.legacy))
    this.legacyPresent = false
  }
}
