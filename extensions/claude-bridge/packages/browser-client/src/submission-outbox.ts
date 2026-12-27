// Only identified submissions have a durable duplicate barrier at the host.
// Store their complete argument list before postMessage returns to the editor.
type Args = [string, string, string, ...unknown[]]
export type SubmissionStorage = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>
interface Pending { args: Args; order: number }
const identified = (args: unknown): args is Args => Array.isArray(args)
  && typeof args[0] === 'string' && !!args[0] && typeof args[1] === 'string' && typeof args[2] === 'string' && !!args[2]

export class SubmissionOutbox {
  private readonly pending = new Map<string, Pending>()
  private readonly sent = new Set<string>()
  private readonly prefix: string
  private order = 0
  private connected = false
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private tabs?: Set<string>

  constructor(private readonly store: () => SubmissionStorage, url: string,
    private readonly send: (args: Args) => void, private readonly restart: () => void,
    private readonly timeout = 15_000) {
    this.prefix = 'bridge:submission:' + url + ':'
    let storage: SubmissionStorage
    try { storage = this.store() } catch { return }
    const saved: Pending[] = []
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i)
      if (!key?.startsWith(this.prefix)) continue
      try {
        const item = JSON.parse(storage.getItem(key) ?? 'null')
        if (identified(item?.args) && Number.isSafeInteger(item.order) && key === this.key(item.args)) saved.push(item)
      } catch { /* An unreadable record cannot authorize a command. */ }
    }
    for (const item of saved.sort((a, b) => a.order - b.order)) {
      this.pending.set(this.key(item.args), item)
      this.order = item.order
    }
  }

  private key(args: Args) { return this.prefix + JSON.stringify([args[0], args[2]]) }

  remember(channel: unknown, args: unknown): boolean {
    if (channel !== 'pty-submit-text' || !identified(args)) return false
    const key = this.key(args)
    this.order = Math.max(Date.now(), this.order + 1)
    const item = { args, order: this.order }
    try {
      const raw = JSON.stringify(item)
      this.store().setItem(key, raw)
      this.pending.set(key, JSON.parse(raw))
    } catch {
      throw new Error('Could not save the message in this browser. Free storage space and try again.')
    }
    this.tabs ??= new Set()
    this.tabs.add(args[0])
    this.pump()
    return true
  }

  open(wait: (args: Args) => void) {
    this.connected = true
    // Include even completed receipts in the first snapshot after a reload.
    for (const { args } of this.pending.values()) wait(args)
    this.pump()
  }

  stop() {
    this.connected = false
    this.sent.clear()
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
  }

  heard(channel?: string, args?: unknown[]) {
    if (channel === 'tab:list-changed' && Array.isArray(args?.[0])) {
      this.tabs = new Set(args[0].map(tab => tab.id))
      this.pump()
    }
    if (channel !== 'session:submission' || !args) return
    const receipt = args[1] as { id?: string; state?: string }
    if (!receipt?.id || !receipt.state || typeof args[0] !== 'string') return
    const key = this.key([args[0], '', receipt.id])
    if (!this.pending.delete(key)) return
    try { this.store().removeItem(key) } catch { /* A replay still carries the original identity. */ }
    this.sent.delete(args[0])
    clearTimeout(this.timers.get(args[0]))
    this.timers.delete(args[0])
    this.pump()
  }

  private pump() {
    if (!this.connected) return
    for (const [key, { args }] of this.pending) {
      const tab = args[0]
      if (!this.tabs?.has(tab) || this.sent.has(tab)) continue
      // A different document may already have received the receipt.
      try { if (this.store().getItem(key) === null) { this.pending.delete(key); continue } } catch { /* Use the retained copy. */ }
      this.sent.add(tab)
      this.timers.set(tab, setTimeout(this.restart, this.timeout))
      try { this.send(args) } catch { /* Retain the identity and reconnect on timeout. */ }
    }
  }
}
