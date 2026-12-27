import { readRecords, recordKey, type ChatRecord } from './chat-records.js'
import { createHash } from 'node:crypto'
import { enqueueState, jsonChunks, replaceFile } from './state-writer.js'
import fs from 'node:fs'
import path from 'node:path'
import { KEPT_PREVIEW_CHARS, type SubmissionUpdate } from '@kamin/bridge-submissions'
import { MAX_CLAIM_ROWS, MAX_CLAIM_TABS } from '@kamin/bridge-client/transcript'
import { workspaceScope } from './workspace-credentials.js'

export interface Delivery {
  chatKey?: string
  conversation: string
  engine: string
  cwd: string
  steer?: boolean
  returning?: boolean
  returnTo?: string
  /** Absent until the write-ahead barrier for the first socket attempt. */
  attempt?: { session: string; window?: string; sent?: boolean; answered?: boolean }
}

function deliverySnapshot(value: Delivery): Delivery {
  const { conversation, engine, cwd, steer, attempt } = value
  if (value.chatKey !== undefined && !recordKey(value.chatKey)) throw new Error('Invalid submission chat key')
  if (typeof conversation !== 'string' || conversation.length > 1024 || !text(engine, 128) || typeof cwd !== 'string' || cwd.length > 32768 ||
      (value.returnTo !== undefined && !text(value.returnTo, 128)) || !boolean(steer) || !boolean(value.returning) || (attempt !== undefined && (!attempt || !text(attempt.session, 1024) ||
        (attempt.window !== undefined && !text(attempt.window, 128)) || !boolean(attempt.sent) || !boolean(attempt.answered))))
    throw new Error('Invalid submission delivery')
  return { ...(value.chatKey && { chatKey: value.chatKey }), conversation, engine, cwd, ...(steer ? { steer } : {}),
    ...(value.returnTo ? { returnTo: value.returnTo } : {}),
    ...(value.returning ? { returning: true } : {}),
    ...(attempt ? { attempt: { session: attempt.session, ...(attempt.window ? { window: attempt.window } : {}),
      ...(attempt.sent ? { sent: true } : {}), ...(attempt.answered ? { answered: true } : {}) } } : {}) }
}

/** Closed tabs have no durable identity. An unanswered send still has an owner. */
export function deliveryKey({ chatKey, conversation, engine, cwd }: Pick<Delivery, 'chatKey' | 'conversation' | 'engine' | 'cwd'>): string {
  return chatKey ?? 'conversation-' + createHash('sha256').update(JSON.stringify([conversation, engine, cwd])).digest('hex')
}

export interface DurableSubmission {
  delivery?: Delivery
  tabId: string
  digest: string
  bytes: number
  receipt: SubmissionUpdate & { text: string }
  /** The composer draft it was sent from (revision, digest): a draft still
   *  holding exactly that after a restart was not cleared before the stop. */
  draft?: { revision: number; digest: string }
  /** The composer's text and attachments when they differ from the message:
   *  what goes back into the input if it was never sent. */
  source?: { text: string; attachments: Array<{ path: string; name: string; ext: string }> }
}
/** The owner and the last proven outcome survive eviction of the prompt itself.
 * Old three-field entries are still duplicate barriers. */
export type Settled = [owner: string, id: string, digest: string, outcome?: 'committed' | 'cancelled' | 'uncertain']
export interface SubmissionState {
  chats?: ChatRecord[]
  submissions: DurableSubmission[]
  consumedRows: Array<[string, string[]]>
  /** Finished submissions whose receipts left memory: tab, id and text digest,
   *  still a duplicate barrier after a restart. Absent in older files. */
  settled?: Settled[]
}
export interface SubmissionStorage {
  catalog?(): ChatRecord[] | undefined
  load(): SubmissionState
  save(state: SubmissionState): void | Promise<void>
}

const MAX_TEXT = 32 * 1024 * 1024
const MAX_SETTLED = 20000
const MAX_FILE = 256 * 1024 * 1024 // JSON escaping can expand retained text sixfold.
async function* ledgerChunks(snapshot: unknown) {
  let bytes = 0
  for await (const chunk of jsonChunks(snapshot)) {
    bytes += Buffer.byteLength(chunk)
    if (bytes > MAX_FILE) throw new Error('Workspace submission state limit reached')
    yield chunk
  }
}

const STATES = new Set(['queued', 'sending', 'native', 'read', 'cancelled', 'uncertain', 'fallback'])
const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= max
const boolean = (value: unknown) => value === undefined || typeof value === 'boolean'

/** Private prompt data, never a reusable token. Invalid state cannot silently
 * remove the duplicate barrier and permit ambiguous delivery a second time. */
export class WorkspaceSubmissionState implements SubmissionStorage {
  // Status updates reuse most receipts. Keep hashes only as long as their receipts live.
  private readonly verified = new WeakMap<DurableSubmission['receipt'], { text: string; bytes: number; digest: string }>()
  private file: string
  private resolved = false
  private readonly scope: string
  constructor(storage: string, root: string, serverUrl: string, token: string, private primary?: { scope?: string }) {
    this.file = path.join(storage, 'workspace-submissions.json')
    this.scope = workspaceScope(root, serverUrl, token)
  }

  private records?: ChatRecord[]
  catalog() { return this.records }
  private preserve?: (file: string) => Promise<unknown>

  load(preserveInvalidJson?: (file: string) => Promise<unknown>): SubmissionState {
    if (this.resolved) return this.read(preserveInvalidJson)!
    // Preserve the original file for its first owner, including while the
    // first save is in flight. A different profile gets an independent queue.
    const sibling = path.join(path.dirname(this.file), 'workspace-submissions-' + this.scope + '.json')
    let separate = !!this.primary?.scope && this.primary.scope !== this.scope
    if (!separate) {
      try { fs.statSync(sibling); separate = true }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    const state = separate ? undefined : this.read(preserveInvalidJson)
    if (!state) this.file = sibling
    else if (this.primary) this.primary.scope = this.scope
    this.resolved = true
    return state ?? this.read(preserveInvalidJson)!
  }

  private read(preserveInvalidJson?: (file: string) => Promise<unknown>): SubmissionState | undefined {
    try {
      if (fs.statSync(this.file).size > MAX_FILE) throw new Error('oversized')
      const raw = fs.readFileSync(this.file, 'utf8')
      let state
      try { state = JSON.parse(raw.replace(/^\uFEFF/, '')) }
      catch {
        // Native recovery may set aside torn JSON. A read failure or a
        // different schema never grants permission to replace the file.
        if (!preserveInvalidJson) throw new Error('invalid JSON')
        this.preserve = preserveInvalidJson
        return { submissions: [], consumedRows: [] }
      }
      if (state.version !== 1 || !/^[a-f0-9]{64}$/.test(state.scope)) throw new Error('invalid scope')
      if (state.scope !== this.scope) {
        if (this.resolved) throw new Error('invalid journal owner')
        return undefined
      }
      const snapshot = this.validate(state)
      this.records = snapshot.chats
      return snapshot
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { submissions: [], consumedRows: [] }
      throw new Error('Workspace submission state is unreadable; restore storage before starting')
    }
  }

  private failures = 0

  save(state: SubmissionState): Promise<void> {
    const snapshot = { version: 1, scope: this.scope, ...this.validate(state) }
    const generation = this.failures
    return enqueueState(this.file, async () => {
      // A queued snapshot may include a reservation refused by a failed
      // predecessor. Never resurrect it on disk. The next fresh save retries.
      if (this.failures !== generation) throw new Error('Previous submission write failed')
      try {
        if (this.preserve) {
          await this.preserve(this.file)
          this.preserve = undefined
        }
        // Short ledgers are the common case. Keep native encoding for bounded
        // receipts and stream large prompts, attachments and transcript claims.
        const small = !snapshot.chats?.length && snapshot.submissions.length <= 64 && !snapshot.settled?.length &&
          snapshot.consumedRows.length === 0 && snapshot.submissions.every(item =>
            !item.source && item.bytes <= 2048 && !item.receipt.warning && item.receipt.id.length <= 128)
        const data = small ? JSON.stringify(snapshot) : ledgerChunks(snapshot)
        await replaceFile(this.file, data, true, false)
      }
      catch (error) { this.failures++; throw error }
    }, this)
  }

  private validContent({ receipt, bytes, digest }: DurableSubmission): boolean {
    const value = receipt.text
    if (typeof value !== 'string' || value.length > MAX_TEXT) return false
    const known = this.verified.get(receipt)
    if (known?.text === value) return known.bytes === bytes && known.digest === digest
    if (bytes !== Buffer.byteLength(value) || bytes > MAX_TEXT ||
        digest !== createHash('sha256').update(value).digest('hex')) return false
    this.verified.set(receipt, { text: value, bytes, digest })
    return true
  }

  private validate(state: SubmissionState): SubmissionState {
    if (!Array.isArray(state.submissions) || state.submissions.length > 10000 ||
        !Array.isArray(state.consumedRows) || state.consumedRows.length > MAX_CLAIM_TABS) throw new Error('Invalid submission state')
    const ids = new Set<string>()
    const identity = (tab: string, id: string) => `${tab.length}:${tab}${id}`
    let bytes = 0
    const submissions = state.submissions.map(item => {
      const receipt = item?.receipt
      if (!text(item?.tabId, 128) || !receipt || !text(receipt.id, 1024) || !this.validContent(item) ||
          receipt.state !== undefined && !STATES.has(receipt.state) ||
          !boolean(receipt.cancelable) || !boolean(receipt.committed) ||
          !(receipt.uuid === undefined || text(receipt.uuid, 1024)) ||
          !(receipt.warning === undefined || typeof receipt.warning === 'string' && receipt.warning.length <= 4096) ||
          !(receipt.createdAt === undefined || Number.isSafeInteger(receipt.createdAt) && receipt.createdAt >= 0)) throw new Error('Invalid submission')
      const draft = item.draft
      if (draft !== undefined && ((draft as unknown) === null || typeof draft !== 'object' || !Number.isSafeInteger(draft.revision) || draft.revision < 0 ||
          typeof draft.digest !== 'string' || !/^[a-f0-9]{64}$/.test(draft.digest))) throw new Error('Invalid submission draft')
      const source = item.source
      const field = (value: unknown) => typeof value === 'string' && value.length <= 4096
      if (source !== undefined && ((source as unknown) === null || typeof source !== 'object' || typeof source.text !== 'string' ||
          !Array.isArray(source.attachments) || source.attachments.length > 256 ||
          source.attachments.some(a => !a || !text(a.path, 4096) || !field(a.name) || !field(a.ext)))) throw new Error('Invalid submission source')
      const key = identity(item.tabId, receipt.id)
      bytes += item.bytes + (source ? Buffer.byteLength(source.text) : 0)
      if (ids.has(key) || bytes > MAX_TEXT) throw new Error('Invalid submission identities')
      ids.add(key)
      const kept = receipt.kept
      if (kept !== undefined && (receipt.state !== 'cancelled' || kept !== null &&
          (!Number.isSafeInteger(kept?.bytes) || kept.bytes < 0 || kept.bytes > MAX_TEXT ||
          !(kept.preview === undefined || typeof kept.preview === 'string' && kept.preview.length <= KEPT_PREVIEW_CHARS) ||
          !(kept.files === undefined || Number.isSafeInteger(kept.files) && kept.files >= 0)))) throw new Error('Invalid kept refusal')
      const queue = receipt.fallbackQueue
      if (queue && (!Number.isSafeInteger(queue.afterOrd) || queue.afterOrd < -1 ||
          !Number.isSafeInteger(queue.enqueuedAt) || queue.enqueuedAt < 0 ||
          !boolean(queue.consumed) || !boolean(queue.dismissed))) throw new Error('Invalid queue receipt')
      return { tabId: item.tabId, digest: item.digest, bytes: item.bytes,
        ...(item.delivery !== undefined ? { delivery: deliverySnapshot(item.delivery) } : {}),
        ...(draft ? { draft: { revision: draft.revision, digest: draft.digest } } : {}),
        ...(source ? { source: { text: source.text,
          attachments: source.attachments.map(a => ({ path: a.path, name: a.name, ext: a.ext })) } } : {}),
        receipt: { id: receipt.id, text: receipt.text, state: receipt.state, uuid: receipt.uuid,
          ...(kept !== undefined ? { rejected: true, kept: kept && { bytes: kept.bytes, preview: kept.preview, files: kept.files } } : {}),
          committed: receipt.committed, cancelable: receipt.cancelable, warning: receipt.warning, createdAt: receipt.createdAt,
          fallbackQueue: queue && { afterOrd: queue.afterOrd, enqueuedAt: queue.enqueuedAt, consumed: queue.consumed, dismissed: queue.dismissed } } }
    })
    const tabs = new Set<string>()
    let rows = 0
    const consumedRows: SubmissionState['consumedRows'] = state.consumedRows.map(item => {
      if (!Array.isArray(item) || item.length !== 2 || !text(item[0], 128) || tabs.has(item[0]) ||
          !Array.isArray(item[1]) || item[1].some(row => !text(row, 2048)) ||
          new Set(item[1]).size !== item[1].length || (rows += item[1].length) > MAX_CLAIM_ROWS) throw new Error('Invalid consumed rows')
      tabs.add(item[0])
      return [item[0], [...item[1]]]
    })
    if (state.settled !== undefined && (!Array.isArray(state.settled) || state.settled.length > MAX_SETTLED)) throw new Error('Invalid settled identities')
    const settled = (state.settled ?? []).map(item => {
      if (!Array.isArray(item) || (item.length !== 3 &&
          (item.length !== 4 || !['committed', 'cancelled', 'uncertain'].includes(item[3]!))) || !text(item[0], 128) || !text(item[1], 1024) ||
          typeof item[2] !== 'string' || !/^[a-f0-9]{64}$/.test(item[2]) ||
          ids.has(identity(item[0], item[1]))) throw new Error('Invalid settled identity')
      ids.add(identity(item[0], item[1]))
      return [...item] as Settled
    })
    return { submissions, consumedRows, ...(state.chats !== undefined && { chats: readRecords(state.chats) }), ...settled.length ? { settled } : {} }
  }
}
