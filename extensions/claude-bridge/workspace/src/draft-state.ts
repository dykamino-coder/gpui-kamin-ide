// Хост владеет черновиками: CAS и атомарная запись предшествуют подтверждению.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { emptyDraft, type WorkspaceDraft, type WorkspaceDraftState, type WorkspaceDraftWireState } from '../../webview/shared/workspace-draft.js'

const MAX_DRAFT = 8 * 1024 * 1024
const MAX_STORE = 32 * 1024 * 1024
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const idValid = (id: string) => /^[\w-]{1,128}$/.test(id) && !['__proto__', 'constructor', 'prototype'].includes(id)

function value(input: unknown): WorkspaceDraft {
  if (!object(input) || typeof input.text !== 'string' || Buffer.byteLength(input.text) > 256 * 1024 ||
      !Array.isArray(input.attachments) || input.attachments.length > 32 ||
      Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
  const attachments = input.attachments.map(item => {
    if (!object(item) || !['path', 'name', 'ext'].every(key => typeof item[key] === 'string' && item[key].length <= 4096) ||
        !item.path || (item.dataUri !== undefined && (typeof item.dataUri !== 'string' || !item.dataUri.startsWith('data:image/'))) ||
        Object.keys(item).some(key => !['path', 'name', 'ext', 'dataUri'].includes(key))) throw new Error('Invalid draft attachment')
    return { path: item.path, name: item.name, ext: item.ext, ...(item.dataUri === undefined ? {} : { dataUri: item.dataUri }) }
  }) as WorkspaceDraft['attachments']
  const draft = { text: input.text, attachments }
  if (Buffer.byteLength(JSON.stringify(draft)) > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
  return draft
}

export class WorkspaceDrafts {
  private readonly file: string
  private readonly scope: string
  private readonly manifests: string
  private readonly encoded = new WeakMap<WorkspaceDraft['attachments'], { hash: string; json?: string; bytes: number }>()
  private states: Record<string, WorkspaceDraftState> = Object.create(null)
  private readonly persisted = new Set<string>()
  constructor(storage: string, root: string, server: string, token: string) {
    this.file = path.join(storage, 'workspace-drafts.json')
    this.scope = createHash('sha256').update(JSON.stringify([root, server, token])).digest('hex')
    this.manifests = path.join(storage, 'workspace-draft-manifests', this.scope)
    if (!fs.existsSync(this.file)) return
    if (fs.statSync(this.file).size > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
    const saved: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'))
    if (!object(saved) || ![1, 2].includes(saved.version as number) || typeof saved.scope !== 'string') throw new Error('Invalid workspace draft store')
    if (saved.scope !== this.scope) return
    if (!object(saved.states) || Object.keys(saved.states).length > 128) throw new Error('Invalid workspace draft sessions')
    const loaded = new Map<string, WorkspaceDraft['attachments']>()
    let bytes = 0
    for (const [id, state] of Object.entries(saved.states)) {
      if (!idValid(id) || !object(state) || !Number.isSafeInteger(state.revision) || (state.revision as number) < 1) throw new Error('Invalid draft revision')
      let draft: WorkspaceDraft
      if (saved.version === 1) draft = value(state.value)
      else {
        if (typeof state.manifest !== 'string' || !/^[a-f0-9]{64}$/.test(state.manifest)) throw new Error('Invalid draft manifest')
        let attachments = loaded.get(state.manifest)
        if (!attachments) {
          const file = path.join(this.manifests, state.manifest + '.json')
          if (fs.statSync(file).size > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
          const json = fs.readFileSync(file, 'utf8')
          if (createHash('sha256').update(json).digest('hex') !== state.manifest) throw new Error('Invalid draft manifest digest')
          attachments = value({ text: '', attachments: JSON.parse(json) }).attachments
          loaded.set(state.manifest, attachments)
          this.persisted.add(state.manifest)
        }
        if (typeof state.text !== 'string' || Buffer.byteLength(state.text) > 256 * 1024) throw new Error('Invalid workspace draft')
        draft = { text: state.text, attachments }
      }
      const manifest = this.manifest(draft.attachments)
      bytes += manifest.bytes + Buffer.byteLength(draft.text) + 128
      if (manifest.bytes + Buffer.byteLength(draft.text) > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
      if (bytes > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
      this.states[id] = { revision: state.revision as number, value: draft }
    }
  }
  get(id: string): WorkspaceDraftState {
    if (!idValid(id)) throw new Error('Invalid draft session')
    const state = this.states[id]
    return state ? { ...structuredClone(state), manifest: this.manifest(state.value.attachments).hash }
      : { revision: 0, value: emptyDraft(), manifest: this.manifest([]).hash }
  }
  update(id: string, revision: unknown, input: unknown) {
    if (!idValid(id)) throw new Error('Invalid draft session')
    const before = this.states[id] ?? { revision: 0, value: emptyDraft() }
    if (!Number.isSafeInteger(revision) || (revision as number) < 0) throw new Error('Invalid draft revision')
    if (!object(input) || typeof input.text !== 'string' || Buffer.byteLength(input.text) > 256 * 1024 ||
        Object.keys(input).some(key => !['text', 'attachments'].includes(key))) throw new Error('Invalid workspace draft')
    const next = 'attachments' in input ? value(input) : { text: input.text, attachments: before.value.attachments }
    const manifest = this.manifest(next.attachments)
    if (Buffer.byteLength(next.text) + manifest.bytes > MAX_DRAFT) throw new Error('Workspace draft exceeds 8 MiB')
    if (revision !== before.revision) return { accepted: false, state: this.wire(before, true) }
    if (before.revision >= Number.MAX_SAFE_INTEGER) throw new Error('Draft revision exhausted')
    const state = { revision: before.revision + 1, value: next }
    this.save({ ...this.states, [id]: state })
    return { accepted: true, state: this.wire(state, next.attachments !== before.value.attachments) }
  }
  private manifest(attachments: WorkspaceDraft['attachments']) {
    let encoded = this.encoded.get(attachments)
    if (!encoded) {
      const json = JSON.stringify(attachments)
      encoded = { hash: createHash('sha256').update(json).digest('hex'), json, bytes: Buffer.byteLength(json) }
      for (const item of attachments) Object.freeze(item)
      Object.freeze(attachments)
      this.encoded.set(attachments, encoded)
    }
    return encoded
  }
  private wire(state: WorkspaceDraftState, includeAttachments: boolean): WorkspaceDraftWireState {
    return { revision: state.revision, manifest: this.manifest(state.value.attachments).hash,
      value: includeAttachments ? state.value : { text: state.value.text } }
  }
  prune(ids: string[]): void {
    const keep = new Set(ids)
    if (Object.keys(this.states).some(id => !keep.has(id))) this.save(Object.fromEntries(Object.entries(this.states).filter(([id]) => keep.has(id))))
  }
  private save(next: Record<string, WorkspaceDraftState>): void {
    if (Object.keys(next).length > 128) throw new Error('Too many workspace drafts')
    let bytes = 0
    const states = Object.fromEntries(Object.entries(next).map(([id, state]) => {
      const manifest = this.manifest(state.value.attachments)
      bytes += manifest.bytes + Buffer.byteLength(state.value.text) + 128
      return [id, { revision: state.revision, text: state.value.text, manifest: manifest.hash }]
    }))
    if (bytes > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
    const data = JSON.stringify({ version: 2, scope: this.scope, states })
    if (Buffer.byteLength(data) > MAX_STORE) throw new Error('Workspace draft store exceeds 32 MiB')
    fs.mkdirSync(this.manifests, { recursive: true, mode: 0o700 })
    for (const state of Object.values(next)) {
      const manifest = this.manifest(state.value.attachments)
      if (this.persisted.has(manifest.hash)) { manifest.json = undefined; continue }
      const file = path.join(this.manifests, manifest.hash + '.json')
      if (fs.existsSync(file)) {
        if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== manifest.hash) throw new Error('Invalid draft manifest digest')
      } else this.replace(file, manifest.json ?? JSON.stringify(state.value.attachments))
      this.persisted.add(manifest.hash)
      // Keep identity/digest metadata, not a second retained copy of every preview.
      manifest.json = undefined
    }
    this.replace(this.file, data)
    this.states = next
  }
  private replace(file: string, data: string): void {
    const temp = file + '.' + randomUUID() + '.tmp'
    try {
      const fd = fs.openSync(temp, 'wx', 0o600)
      try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
      fs.renameSync(temp, file)
      if (process.platform !== 'win32') {
        const directory = fs.openSync(path.dirname(file), 'r')
        try { fs.fsyncSync(directory) } finally { fs.closeSync(directory) }
      }
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
  }
}
