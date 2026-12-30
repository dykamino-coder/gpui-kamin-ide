// One ordered stream per archive. Only the newest pending value per key is
// retained. A forget is a fence: no pre-disable draft may cross it, including
// an unsuccessful write being retried. Never put reads behind unrelated saves.
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { beginWrite } from "../confirm-writes.js"
import { dismissNotice, notice } from "../store-recovery.js"
import { forgetViewStates, loadViewState, rescueArchive, saveViewState } from "./webview-state-store.js"

const RETRY_MS = 5000
const WARN_MS = 30_000
const WARN_BYTES = 16_777_216 // Two recent-view cache budgets, measured as serialized UTF-8.
const STORE = "webview-view-states"
type Owner = [string, string, string]
interface Pending { state: unknown; bytes: number; since: number }
const serialize = (state: unknown): string | undefined => JSON.stringify(state)
const ownerOf = (key: string) => {
  const owner = ViewOwnerKey.parse(key)
  return owner && JSON.stringify([owner.extensionId, owner.providerPath, owner.viewId])
}

export class ViewArchive {
  private readonly pending = new Map<string, Pending>()
  private readonly forgetting = new Map<string, Owner>()
  private readonly reads = new Map<string, Promise<unknown>>()
  private writing: { done: Promise<boolean>; result: Promise<boolean> } | undefined
  private retry?: NodeJS.Timeout
  private warned = false
  private alarm?: NodeJS.Timeout
  private bytes = 0
  private active?: Pending

  constructor(private readonly root: string) {}

  private publishing?: string
  private readonly rescue = () => {
    try { rescueArchive(this.root, this.publishing, this.forgetting.values(), this.pending) }
    catch (error) { console.warn("[webview] emergency archive failed", error) }
  }

  private admit(): void {
    beginWrite()
    if (!this.pending.size && !this.forgetting.size) {
      process.off("exit", this.rescue)
      process.once("exit", this.rescue)
    }
  }

  end(): void { process.off("exit", this.rescue) }

  load(key: string): unknown {
    const draft = this.pending.get(key)
    if (draft) return draft.state
    if (this.forgetting.has(ownerOf(key) ?? "")) return undefined
    const existing = this.reads.get(key)
    if (existing) return existing
    const read = loadViewState(this.root, key).then(value => {
      const latest = this.pending.get(key)
      if (latest) return latest.state
      return this.forgetting.has(ownerOf(key) ?? "") ? undefined : value
    }).finally(() => { this.reads.delete(key) })
    this.reads.set(key, read)
    return read
  }

  private warn(): void {
    if (this.warned) return
    this.warned = true
    clearTimeout(this.alarm)
    delete this.alarm
    notice(STORE, "save pending", "Keep the app open while drafts are saving. If the delay continues, check disk space and folder permissions.", true)
  }

  private checkAge(): void {
    delete this.alarm
    if (this.warned) return
    let oldest = this.active?.since ?? Infinity
    for (const draft of this.pending.values()) oldest = Math.min(oldest, draft.since)
    if (oldest === Infinity) return
    const remaining = oldest + WARN_MS - performance.now()
    if (remaining <= 0) this.warn()
    else this.alarm = setTimeout(() => { this.checkAge() }, remaining).unref()
  }

  private remove(key: string, draft: Pending): void {
    this.pending.delete(key)
    this.bytes -= draft.bytes
  }

  save(key: string, state: unknown, bytes = Buffer.byteLength(serialize(state) ?? "")): void {
    this.admit()
    const prior = this.pending.get(key)
    // Coalescing edits must not restart the clock. A replacement arriving
    // during publication is the first edit outside the active generation.
    const since = prior && prior !== this.active ? prior.since : performance.now()
    this.pending.set(key, { state, bytes, since })
    this.bytes += bytes - (prior?.bytes ?? 0)
    if (this.bytes >= WARN_BYTES) this.warn()
    else if (!this.alarm && !this.warned) this.checkAge()
    if (!this.writing && !this.retry) void this.flush()
  }

  forget(...owner: Owner): void {
    this.admit()
    const id = JSON.stringify(owner)
    for (const [key, draft] of this.pending) if (ownerOf(key) === id) this.remove(key, draft)
    this.forgetting.set(id, owner)
    if (!this.writing && !this.retry) void this.flush()
  }

  async flush(closing = false): Promise<boolean> {
    clearTimeout(this.retry)
    delete this.retry
    while (this.writing || this.pending.size || this.forgetting.size) {
      if (!this.writing) {
        // A live caller needs the first failure immediately. Continue trying
        // unrelated drafts, and join that work before stopping the child.
        let refuse!: () => void
        const failed = new Promise<boolean>(resolve => { refuse = () => { resolve(false) } })
        const done = this.publish(refuse).finally(() => { this.writing = undefined })
        this.writing = { done, result: Promise.race([failed, done]) }
      }
      if (!await (closing ? this.writing.done : this.writing.result)) return false
    }
    return true
  }

  private async publish(refuse: () => void): Promise<boolean> {
    let failed = false
    const report = (error: unknown) => {
      refuse()
      this.warn()
      console.warn("[webview] archive operation failed", error)
    }
    // Snapshot the work list. Newer edits replace pending entries and the
    // drain rechecks them before confirming success.
    for (const [id, owner] of [...this.forgetting]) {
      try {
        await Promise.allSettled([...this.reads].filter(([key]) => ownerOf(key) === id).map(([, read]) => read))
        await forgetViewStates(this.root, ...owner)
        if (this.forgetting.get(id) === owner) this.forgetting.delete(id)
      } catch (error) { failed = true; report(error) }
    }
    for (const key of [...this.pending.keys()]) {
      const draft = this.pending.get(key)
      if (!draft) continue
      if (this.forgetting.has(ownerOf(key) ?? "")) continue
      try {
        await this.reads.get(key)?.catch(() => undefined)
        if (this.pending.get(key) !== draft) continue
        this.active = draft
        await saveViewState(this.root, key, draft.state, tmp => { this.publishing = tmp })
        if (this.pending.get(key) === draft) this.remove(key, draft)
      } catch (error) { failed = true; report(error) }
      finally { delete this.active; delete this.publishing }
    }
    if (failed) {
      this.retry = setTimeout(() => { void this.flush() }, RETRY_MS).unref()
      return false
    }
    if (!this.pending.size && !this.forgetting.size) {
      this.end()
      clearTimeout(this.alarm)
      delete this.alarm
      if (this.warned) dismissNotice(STORE)
      this.warned = false
    }
    return true
  }
}
