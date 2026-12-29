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
  /** `told`: the host has named the pick, so its silence ends it. */
  private readonly picks = new Map<string, { to: Selection; told?: boolean }>()

  /** A new connection: its first tab list names the picks that still hold. */
  open() {
    this.picks.clear()
    this.load()
  }

  /** Where a message written now goes: the chat, on the engine the person picked last. */
  destination(tab: string): Destination | undefined {
    const route = this.routes.get(tab)
    return route && { ...route, ...this.picks.get(tab)?.to }
  }

  pick([tab, model, engine]: unknown[]) {
    if (typeof tab !== 'string' || typeof model !== 'string' || typeof engine !== 'string') return
    if (engine === this.routes.get(tab)?.engine) this.picks.delete(tab)
    else this.picks.set(tab, { to: { engine, model, effort: undefined } })
    this.follow(tab)
  }

  /** The person picked an engine: what still waits on this page goes there too. */
  private follow(tab: string) {
    const { engine: next, model: chosen, effort } = this.destination(tab) ?? {}
    for (const [key, { args }] of this.pending) {
      const item = args[0] === tab ? this.current(key) : undefined
      if (!item?.engine || item.returning || item.engine === next) continue
      Object.assign(item, { engine: next, model: chosen, effort })
      this.save(key, item)
    }
  }

  /** The chat's session says which engine it is on before the tab list does.
   *  A refused pick leaves the chat where it was. */
  private restarted(tab: unknown, data: unknown) {
    const { engine, model, effort, engineNotice, sessionId, leaving } = (data ?? {}) as Selection & { engineNotice?: unknown; sessionId?: unknown; leaving?: unknown }
    const route = typeof tab === 'string' ? this.routes.get(tab) : undefined
    if (!route || leaving) return false
    // The engine the chat was on already: it opened, and the pick is still on its way.
    if (engine && engine !== route.engine) {
      Object.assign(route, { engine, model, effort })
      this.picks.delete(tab as string)
    } else if (engineNotice && !sessionId) this.picks.delete(tab as string)
    return true
  }

  moved(item: Pending) {
    const route = this.destination(item.args[0])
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
  learn(channel: string | undefined, value: unknown, data?: unknown) {
    if (channel === 'session-restarted') return this.restarted(value, data)
    if (channel !== 'tab:created' && channel !== 'tab:list-changed') return false
    const routes = this.routes
    const list = channel === 'tab:list-changed'
    if (list && !Array.isArray(value)) return false
    if (list) routes.clear()
    type Row = Destination & { id: string; goesTo?: Selection }
    for (const tab of list ? value as Row[] : [value as Row]) {
      if (!tab?.id) continue
      const { chatKey, conversationId, cwd, engine, continuedFrom, model, effort } = tab
      routes.set(tab.id, { chatKey, conversationId, cwd, engine, continuedFrom, model, effort })
      const pick = this.picks.get(tab.id)
      if (tab.goesTo?.engine) {
        this.picks.set(tab.id, { to: { ...tab.goesTo, effort: undefined }, told: true })
        this.follow(tab.id)
      } else if (pick?.told || pick?.to.engine === engine) this.picks.delete(tab.id)
    }
    for (const id of this.picks.keys()) if (!routes.has(id)) this.picks.delete(id)
    for (const [key, row] of this.pending) {
      const current = routes.get(row.args[0])
      if (!row.chatKey || current?.chatKey !== row.chatKey || row.conversationId || !current.conversationId) continue
      const item = this.current(key)
      if (!item || item.conversationId || item.chatKey !== current.chatKey || item.engine !== this.destination(row.args[0])?.engine) continue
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
