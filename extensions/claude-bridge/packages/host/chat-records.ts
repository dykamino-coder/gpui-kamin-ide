import { randomUUID } from 'node:crypto'
import type { Address } from './submission-address.js'
import type { Target } from './submission-journal.js'

export interface ChatRecord {
  key: string
  ids: string[]
  engine: string
  cwd: string
}

export function recordKey(value: unknown): value is string {
  return typeof value === 'string' && /^conversation-[a-f0-9-]{36}$/.test(value)
}

export function readRecords(rows: ChatRecord[] = []) {
  if (!Array.isArray(rows)) throw new Error('Invalid submission chats')
  const keys = new Set<string>(), ids = new Set<string>()
  return rows.map(({ key, ids: conversations, engine, cwd }) => {
    if (!recordKey(key) || keys.has(key) || !Array.isArray(conversations) ||
        typeof engine !== 'string' || engine.length > 128 || typeof cwd !== 'string' || cwd.length > 32768)
      throw new Error('Invalid chat record')
    keys.add(key)
    for (const id of conversations) {
      if (!id || typeof id !== 'string' || id.length > 1024 || ids.has(id)) throw new Error('Invalid chat identity')
      ids.add(id)
    }
    return { key, ids: [...conversations], engine, cwd }
  })
}

/** One catalog per journal (and therefore per account). A tab only points
 * at a record. Delayed writes carry the immutable key of their own record. */
export class ChatRecords {
  private readonly chats = new Map<string, ChatRecord>()
  private readonly ids = new Map<string, ChatRecord>()
  private readonly open = new Map<string, ChatRecord>()
  private revision = 0
  private written = 0

  constructor(private changed: () => void) {}

  load(records?: ChatRecord[]) {
    for (const record of records ?? []) {
      if (this.chats.has(record.key)) continue
      this.chats.set(record.key, record)
      for (const id of record.ids) this.ids.set(id, record)
    }
  }

  private change() {
    this.revision++
    this.changed()
  }

  // Only the host may create or extend a record. The first named identity
  // belongs to the open empty chat. Any later name needs proof of continuity.
  bind(tab: string, target?: Target): Target | undefined {
    if (!target) return
    const { conversation: id, engine, cwd, continuedFrom } = target
    const prior = this.open.get(tab)
    const seed = target.chatKey ? this.chats.get(target.chatKey) : undefined
    let row = id ? this.ids.get(id) : undefined
    if (!row && id) {
      row = continuedFrom?.map(old => this.ids.get(old)).find(Boolean)
      if (!row && prior && !prior.ids.length) row = prior
      if (!row && seed && !seed.ids.length) row = seed
    }
    if (!id && seed) row = seed
    if (!id && !row && prior && !prior.ids.length && !target.chatKey) row = prior
    if (!row) {
      const key = !seed && recordKey(target.chatKey) ? target.chatKey : 'conversation-' + randomUUID()
      row = { key, engine, cwd, ids: [] }
      this.chats.set(key, row)
      this.change()
    }
    if (id && !this.ids.has(id)) {
      row.ids.push(id)
      this.ids.set(id, row)
      this.change()
    }
    if (engine !== row.engine || cwd !== row.cwd) {
      Object.assign(row, { engine, cwd })
      this.change()
    }
    this.open.set(tab, row)
    return { ...target, chatKey: row.key, ...(row.ids.length > 1 && { continuedFrom: [...row.ids] }) }
  }

  projection(tab: string) {
    const row = this.open.get(tab)
    return row && { chatKey: row.key, ...(row.ids.length > 1 && { continuedFrom: [...row.ids] }) }
  }

  // A legacy address is usable only if the conversation itself is known.
  lookup(route: Address) {
    return route.chatKey ?? this.ids.get(route.conversation)?.key
  }

  /** The history can open this chat again; an empty one ends with its tab. */
  reopens(route: Address) {
    return !!route.conversation || !!this.chats.get(route.chatKey ?? '')?.ids.length
  }

  close(tab: string) {
    if (this.open.delete(tab)) this.change()
  }

  get dirty() { return this.written < this.revision }

  snapshot(referenced: Set<string>, history?: string[]) {
    for (const row of this.open.values()) referenced.add(row.key)
    for (const id of history ?? []) {
      const row = this.ids.get(id)
      if (row) referenced.add(row.key)
    }
    const revision = this.revision
    const rows = [...this.chats.values()].filter(row => referenced.has(row.key) || (!history && row.ids.length))
    return {
      rows: rows.map(row => ({ ...row, ids: [...row.ids] })),
      saved: () => {
        this.written = Math.max(this.written, revision)
        if (this.revision !== revision) return
        for (const [key, row] of this.chats) {
          if (referenced.has(key) || (!history && row.ids.length)) continue
          this.chats.delete(key)
          for (const id of row.ids) this.ids.delete(id)
        }
      },
    }
  }
}
