import { addressed, identified, SubmissionRecords, type Args, type Pending, type ReplayOptions } from './submission-storage.js'

export type { ReplayOptions } from './submission-storage.js'

interface Ports {
  submit(args: Args): void
  action(tab: string, id: string, action: 'steer' | 'cancel'): void
  cancel(tab: string, id: string): void
  buffered(): number
  restart(): void
}

export class SubmissionOutbox {
  private records?: SubmissionRecords
  private owner?: string
  private readonly sent = new Map<string, string>()
  private readonly cancelling = new Map<string, { checked: boolean; refusal?: string }>()
  private restoring = new Set<string>()
  private timer?: ReturnType<typeof setTimeout>
  private buffered = 0
  private tabs?: Set<string>
  private snapshot = false
  private connected = false

  constructor(private readonly options: ReplayOptions, private readonly url: string, private readonly ports: Ports) {}

  open(owner: unknown, wait: (args: Args) => void): boolean {
    // An older host supplies no owner. Never carry a queue across unverified
    // sessions. Such a host keeps its original direct send path.
    if (this.records && owner !== this.owner) return false
    if (typeof owner !== 'string' || !owner) return true
    this.owner = owner
    this.records ??= new SubmissionRecords(this.options.submissionStorage!, this.url, owner)
    this.records.open()
    // Name even completed receipts in the first snapshot after a reload.
    for (const { args } of this.records.pending.values()) wait(args)
    this.connected = true
    this.snapshot = true
    this.progress()
    return true
  }

  clear() { this.stop(); this.records?.load(true) }

  stop() {
    this.connected = false
    this.tabs = undefined
    this.snapshot = false
    this.restoring = new Set()
    this.sent.clear()
    this.cancelling.clear()
    clearTimeout(this.timer)
  }

  remember(channel: unknown, args: unknown): boolean {
    const records = this.records
    if (!records) return false
    if (channel === 'pty-submit-text' && identified(args)) {
      records.load()
      records.add(args, records.destination(args[0]))
      this.pump()
      return true
    }
    if (!Array.isArray(args)) return false
    const [tab, id, action] = args
    if (channel === 'change-model') records.pick(args)
    if (channel === 'session:escape') {
      for (const [key, prior] of records.ordered()) {
        if (prior.args[0] !== tab) continue
        const item = records.current(key)
        if (item) this.cancel(key, item)
      }
      // The live stop belongs only to this connection. Never replay a stop
      // against a subsequent turn, even if a targeted cancellation must retry.
      return !this.connected || this.snapshot
    }
    if (channel !== 'submission-action') return false
    if (action !== 'cancel' && action !== 'steer') return false
    const key = records.key(tab, id)
    const item = records.current(key)
    if (!item) return false
    if (action === 'cancel') this.cancel(key, item)
    else if (!item.returning && !item.actions.includes('cancel')) {
      item.actions.push(action)
      records.save(key, item)
    }
    return true
  }

  private cancel(key: string, item: Pending) {
    const [tab, , id] = item.args
    if (this.records!.moved(item)) return this.restore(key, true)
    item.actions = ['cancel']
    if (!item.attempted) item.returning = true
    this.records!.save(key, item)
    if (item.returning) {
      this.ports.cancel(tab, id)
      this.restore(key, false)
    } else if (this.connected && !this.snapshot && !this.cancelling.has(key)) {
      this.sent.set(tab, key)
      const check: { checked: boolean; refusal?: string } = { checked: !this.options.hasSubmission }
      this.cancelling.set(key, check)
      try { this.ports.action(tab, id, 'cancel') }
      catch { this.ports.restart(); return }
      // The socket may have accepted the frame without the host seeing it.
      // Snapshot absence alone cannot distinguish that from a pending fsync.
      void this.options.hasSubmission?.(tab, id).then(found => {
        if (this.cancelling.get(key) !== check) return
        check.checked = true
        if (!found) this.heard('session:submission', [tab, { id, state: 'cancelled' }])
        else if (check.refusal) this.heard('session:submission', [tab, { id, actionRejected: true, warning: check.refusal }])
      }).catch(() => { if (this.cancelling.get(key) === check) this.ports.restart() })
      this.progress()
    }
  }

  heard(channel?: string, args?: unknown[]) {
    if (!this.connected) return
    const records = this.records!
    if (channel === 'workspace:snapshot-start') this.snapshot = true
    if (records.learn(channel, args?.[0], args?.[1])) {
      if (channel === 'tab:list-changed') this.tabs = new Set(records.routes.keys())
      this.pump()
    }
    if (channel === 'workspace:snapshot-end') {
      this.snapshot = false
      this.pump()
    }
    if (channel !== 'session:submission' || !args) return
    const receipt = args[1] as { id?: string; state?: string; actionRejected?: boolean; warning?: string; rejected?: boolean; committed?: boolean }
    if (!receipt?.id || (!receipt.state && !receipt.actionRejected) || typeof args[0] !== 'string') return
    const tab = args[0]
    const key = records.key(tab, receipt.id)
    if (!records.pending.has(key) || records.pending.get(key)?.returning) return
    const item = records.current(key)
    if (item && this.tabs && records.moved(item)) return
    if (item?.actions.includes('cancel')) {
      const check = this.cancelling.get(key)
      if (receipt.state === 'cancelled' && !receipt.rejected) {
        item.returning = true
        this.cancel(key, item)
      } else if (receipt.state !== 'cancelled' && (receipt.state === 'read' || receipt.committed)) {
        this.options.cancelNotice?.(tab, 'The CLI already received this message. It could not be cancelled.')
      } else if (receipt.actionRejected) {
        if (!check) return
        const why = receipt.warning || 'The message could not be cancelled. Check the conversation.'
        if (!check.checked) { check.refusal = why; return }
        this.options.cancelNotice?.(tab, why)
      } else if (receipt.state !== 'cancelled' && receipt.state !== 'uncertain') return
      this.cancelling.delete(key)
    } else if (!receipt.state) return
    if (this.sent.get(tab) === key) this.sent.delete(tab)
    if (item && !item.returning) {
      // The durable receipt lets actions follow their own message, before
      // the next message can leave this chat.
      if (receipt.state !== 'cancelled' && !item.actions.includes('cancel')) {
        for (const action of item.actions) {
          try { this.ports.action(tab, receipt.id, action) }
          catch { this.ports.restart(); return }
        }
      }
      records.remove(key)
    }
    this.pump()
  }

  private restore(key: string, orphan: boolean) {
    const active = this.restoring
    if (active.has(key) || !this.options.returnSubmission) return
    const records = this.records!
    active.add(key)
    const run = async () => {
      const latest = records.current(key)
      if (!latest || orphan && (!this.connected || active !== this.restoring)) return
      if (orphan && latest.attempted && !latest.returning) {
        const [tab, , id, , address] = addressed(latest)
        const result = await this.options.admission?.(tab, id, address)
        if (!this.connected || active !== this.restoring || !records.current(key)) return
        if (result === true) return records.remove(key)
        if (result !== false) return // Absence from a snapshot proves nothing.
      }
      const chat = records.recovery(latest)
      const { engine, model, effort } = latest
      await this.options.returnSubmission!(chat?.args ?? latest.args, orphan && !chat, latest.cwd, latest.order, { engine, model, effort })
      if (chat?.switched) this.options.cancelNotice?.(chat.args[0], 'The engine changed. Your message is back in the input.')
      records.remove(key)
    }
    const work = globalThis.navigator?.locks ? navigator.locks.request(key, run) : run()
    void work.catch(() => { /* Keep the recovery record until the next snapshot. */ })
      .finally(() => active.delete(key))
  }

  private pump() {
    if (!this.connected) return
    if (this.snapshot || !this.tabs) {
      this.progress()
      return
    }
    const records = this.records!
    for (const [key, previous] of records.ordered()) {
      const tab = previous.args[0]
      if (this.sent.has(tab) && !records.moved(previous)) continue
      const item = records.current(key)
      if (!item) continue
      if (records.moved(item) || item.returning) {
        this.sent.delete(tab)
        this.restore(key, records.moved(item))
        continue
      }
      if (item.actions.includes('cancel')) { this.cancel(key, item); continue }
      if (item.chatKey && item.attempted && this.options.admission) {
        const scope = this.restoring
        this.sent.set(tab, key)
        void this.options.admission(tab, item.args[2], addressed(item)[4]).then(known => {
          if (scope !== this.restoring || this.sent.get(tab) !== key) return
          if (known === true) return this.heard('session:submission', [tab, { id: item.args[2], state: 'queued' }])
          if (known !== false) return this.ports.restart()
          const latest = records.current(key)
          if (latest && !records.moved(latest) && !latest.actions.includes('cancel')) this.ports.submit(addressed(latest))
        }).catch(() => { if (scope === this.restoring) this.ports.restart() })
        continue
      }
      const previousAttempt = item.attempted
      item.attempted = true
      records.save(key, item)
      this.sent.set(tab, key)
      try { this.ports.submit(addressed(item)) }
      catch {
        // A synchronous throw, unlike a lost receipt, did not post a frame.
        item.attempted = previousAttempt
        records.save(key, item)
        this.ports.restart()
        return
      }
    }
    this.progress()
  }

  // Measure silence, not total transfer time. Sampling the browser's send
  // buffer also covers a large upload on a link with no inbound traffic.
  progress() {
    clearTimeout(this.timer)
    if (!this.connected || !this.records?.pending.size || (!this.snapshot && this.tabs && !this.sent.size)) return
    this.buffered = this.ports.buffered()
    this.timer = setTimeout(() => {
      if (this.ports.buffered() < this.buffered) this.progress()
      else this.ports.restart()
    }, this.options.receiptTimeoutMs ?? 15_000)
  }
}
