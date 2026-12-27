import { canRestore } from '@kamin/bridge-client/session/handoff'

// One key per message: another document can acknowledge one send without
// overwriting a concurrent append. The host journal arbitrates duplicate sends.
export type SubmissionStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>
export type Args = [string, string, string, ...unknown[]]
export interface Selection { engine?: string; model?: string; effort?: string }
export interface Destination extends Selection { chatKey?: string; continuedFrom?: string[]; conversationId?: string; cwd?: string }
export interface Pending extends Destination {
  args: Args
  order: number
  attempted: boolean
  actions: ('steer' | 'cancel')[]
  returning?: boolean
  memory?: boolean
}


/** Address as seen by the composer, including on the first retry after a reload. */
export function addressed({ args, chatKey, conversationId, engine, cwd, model, effort }: Pending): Args {
  if (!engine) return args
  return [args[0], args[1], args[2], args[3], { ...(chatKey && { chatKey }), conversationId: conversationId ?? '', engine, cwd: cwd ?? '', model, effort }]
}

export const identified = (args: unknown): args is Args => Array.isArray(args)
  && typeof args[0] === 'string' && !!args[0] && typeof args[1] === 'string' && typeof args[2] === 'string' && !!args[2]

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
      && (item.chatKey === undefined || typeof item.chatKey === 'string')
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
      for (let i = storage.length - 1; i >= 0; i--) {
        const key = storage.key(i)
        if (!key?.startsWith(this.endpoint)) continue
        // Unscoped records from older builds have no proven owner.
        if (key.startsWith(this.endpoint + '[')) { storage.removeItem(key); continue }
        if (!key.startsWith(this.prefix)) continue
        const item = this.current(key)
        if (clear || !item) this.remove(key)
        else this.order = Math.max(this.order, item.order)
      }
    } catch { /* This page can still send and reconnect in memory. */ }
  }

  readonly routes = new Map<string, Destination>()

  moved(item: Pending) {
    const route = this.routes.get(item.args[0])
    if (!route || item.engine !== route.engine) return true
    if (item.chatKey) return item.chatKey !== route.chatKey || !!item.conversationId && item.conversationId !== route.conversationId
    return !!item.engine && !item.conversationId && !!route.chatKey ||
      (item.conversationId ?? '') !== (route.conversationId ?? '') || item.cwd !== route.cwd
  }

  // Routing an edit and replaying a send require different evidence.
  // A new engine cannot receive the old send, but the draft still belongs
  // to this chat, including a server-confirmed successor of its journal.
  recovery(item: Pending) {
    for (const [id, route] of this.routes) {
      const same = item.chatKey ? item.chatKey === route.chatKey :
        item.cwd === route.cwd && canRestore(item.conversationId, route.conversationId, route.continuedFrom)
      if (same) {
        const args: Args = [...item.args]
        args[0] = id
        return { args, switched: item.engine !== route.engine }
      }
    }
  }

  // A tab can have held several other chats between snapshots. Only
  // the immutable chat key proves continuity across that gap.
  learn(channel: string, value: unknown) {
    const routes = this.routes
    const list = channel === 'tab:list-changed'
    if (list && !Array.isArray(value)) return false
    if (list) routes.clear()
    for (const tab of list ? value as Array<Destination & { id: string }> : [value as Destination & { id: string }]) {
      if (!tab?.id) continue
      const { chatKey, conversationId, cwd, engine, continuedFrom, model, effort } = tab
      routes.set(tab.id, { chatKey, conversationId, cwd, engine, continuedFrom, model, effort })
    }
    for (const [key, row] of this.pending) {
      const current = routes.get(row.args[0])
      if (!row.chatKey || current?.chatKey !== row.chatKey || row.conversationId || !current.conversationId) continue
      const item = this.current(key)
      if (!item || item.conversationId || item.chatKey !== current.chatKey || item.engine !== current.engine) continue
      item.conversationId = current.conversationId
      this.save(key, item)
    }
    return list
  }

  ordered() {
    return [...this.pending].sort(([, a], [, b]) => a.order - b.order)
  }
}

export interface ReplayOptions {
  /** Opt into replay on hosts that partition storage by the signed-in identity. */
  submissionStorage?: () => SubmissionStorage
  /** Reconnect a silent socket with outstanding receipts. */
  receiptTimeoutMs?: number
  /** Return a cancelled send or rescue an orphan into a new chat's draft. */
  returnSubmission?: (args: Args, orphan: boolean, cwd?: string, order?: number, selection?: Selection) => Promise<void>
  /** An ordered read behind any acceptance still writing its receipt. */
  hasSubmission?: (tab: string, id: string) => Promise<boolean>
  /** True even after a tab is gone and its receipt has left the visible window. */
  admission?: (tab: string, id: string, address: unknown) => Promise<boolean | undefined>
  cancelNotice?: (tab: string, message: string) => void
}
