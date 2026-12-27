// One key per message: another document can acknowledge one send without
// overwriting a concurrent append. The host journal arbitrates duplicate sends.
export type SubmissionStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>
export type Args = [string, string, string, ...unknown[]]
export interface Selection { engine?: string; model?: string; effort?: string }
export interface Destination extends Selection { conversationId?: string; cwd?: string }
export function destination({ conversationId, cwd, engine, model, effort }: Destination): Destination {
  return { conversationId, cwd, engine, model, effort }
}

export interface Pending extends Destination {
  args: Args
  order: number
  attempted: boolean
  actions: ('steer' | 'cancel')[]
  returning?: boolean
  memory?: boolean
}


/** Address as seen by the composer, including on the first retry after a reload. */
export function addressed({ args, conversationId, engine, cwd, model, effort }: Pending): Args {
  if (!engine) return args
  return [args[0], args[1], args[2], args[3], { conversationId: conversationId ?? '', engine, cwd: cwd ?? '', model, effort }]
}

export function engineChanged(item: Pending, current?: Destination): boolean {
  return !item.attempted && !!item.conversationId && item.conversationId === current?.conversationId &&
    item.cwd === current.cwd && item.engine !== current.engine
}

export const identified = (args: unknown): args is Args => Array.isArray(args)
  && typeof args[0] === 'string' && !!args[0] && typeof args[1] === 'string' && typeof args[2] === 'string' && !!args[2]

const lifetime = 24 * 60 * 60 * 1000

export class SubmissionRecords {
  private readonly endpoint: string
  private readonly prefix: string
  readonly pending = new Map<string, Pending>()
  private order = 0

  constructor(private readonly store: () => SubmissionStorage, url: string, owner: string) {
    this.endpoint = 'bridge:submission:' + url + ':'
    this.prefix = this.endpoint + owner + ':'
  }

  key(tab: string, id: string) { return this.prefix + JSON.stringify([tab, id]) }

  add(args: Args, destination?: Destination) {
    const key = this.key(args[0], args[2])
    if (this.pending.has(key)) return
    this.order = Math.max(Date.now(), this.order + 1)
    const item = { args: structuredClone(args), ...destination, order: this.order, attempted: false, actions: [] }
    this.pending.set(key, item)
    this.save(key, item)
  }

  save(key: string, item: Pending) {
    try {
      this.store().setItem(key, JSON.stringify({ ...item, memory: undefined }))
      item.memory = false
    } catch {
      // Quota and privacy settings must not turn a legal send into a refusal.
      item.memory = true
      // Never leave a replayable copy behind if a cancellation no longer fits.
      if (item.returning || item.actions.includes('cancel')) {
        try { this.store().removeItem(key) } catch { /* storage is unavailable */ }
      }
    }
  }

  remove(key: string) {
    this.pending.delete(key)
    try { this.store().removeItem(key) } catch { /* Replay still uses the same ID. */ }
  }

  private read(storage: SubmissionStorage, key: string): Pending | undefined {
    let item
    const value = storage.getItem(key)
    try { item = JSON.parse(value ?? 'null') } catch { return }
    if (identified(item?.args) && key === this.key(item.args[0], item.args[2])
      && (item.conversationId === undefined || typeof item.conversationId === 'string')
      && (item.model === undefined || typeof item.model === 'string')
      && (item.effort === undefined || typeof item.effort === 'string')
      && (item.engine === undefined || typeof item.engine === 'string')
      && (item.cwd === undefined || typeof item.cwd === 'string')
      && Number.isSafeInteger(item.order) && typeof item.attempted === 'boolean'
      && Array.isArray(item.actions) && item.actions.every((a: unknown) => a === 'steer' || a === 'cancel')) return item
  }

  // Check the shared record again before acting: a peer can have cancelled,
  // attempted or settled this message since our snapshot.
  current(key: string) {
    const item = this.pending.get(key)
    if (item?.memory) return item
    try {
      const latest = this.read(this.store(), key)
      if (latest) this.pending.set(key, latest)
      else this.pending.delete(key)
      return latest
    } catch { return item }
  }

  load(clear = false) {
    if (clear) this.pending.clear()
    try {
      const storage = this.store()
      const cutoff = Date.now() - lifetime
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i)
        if (!key?.startsWith(this.endpoint)) continue
        // Unscoped records from older builds have no proven owner.
        if (key.startsWith(this.endpoint + '[')) { storage.removeItem(key); continue }
        if (!key.startsWith(this.prefix)) {
          // A different account cannot replay this record. Expire abandoned
          // accounts too, even if their owner never signs in here again.
          const value = storage.getItem(key)
          try {
            if (JSON.parse(value ?? 'null')?.order < cutoff) storage.removeItem(key)
          } catch { storage.removeItem(key) }
          continue
        }
        const item = this.current(key)
        if (clear || !item || item.order < cutoff) this.remove(key)
        else this.order = Math.max(this.order, item.order)
      }
    } catch { /* This page can still send and reconnect in memory. */ }
  }

  ordered() {
    return [...this.pending].sort(([, a], [, b]) => a.order - b.order)
  }
}
