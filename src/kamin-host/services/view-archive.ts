// One ordered stream per archive. Only the newest pending value per key is
// retained. A forget is a fence: no pre-disable draft may cross it, including
// an unsuccessful write being retried. Never put reads behind unrelated saves.
import { ViewOwnerKey } from "../../exthost/api/webview-key.js"
import { notice } from "../store-recovery.js"
import { forgetViewStates, loadViewState, saveViewState } from "./webview-state-store.js"

const RETRY_MS = 5000
type Owner = [string, string, string]
interface Pending { state: unknown }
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

  constructor(private readonly root: string) {}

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

  save(key: string, state: unknown): void {
    this.pending.set(key, { state })
    if (!this.writing && !this.retry) void this.flush()
  }

  forget(...owner: Owner): void {
    const id = JSON.stringify(owner)
    for (const key of this.pending.keys()) if (ownerOf(key) === id) this.pending.delete(key)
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
      if (!this.warned) notice("webview-view-states", "save failed", "Form changes are pending. Retrying automatically.", true)
      this.warned = true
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
    for (const [key, draft] of [...this.pending]) {
      if (this.forgetting.has(ownerOf(key) ?? "")) continue
      try {
        await this.reads.get(key)?.catch(() => undefined)
        if (this.pending.get(key) !== draft) continue
        await saveViewState(this.root, key, draft.state)
        if (this.pending.get(key) === draft) this.pending.delete(key)
      } catch (error) { failed = true; report(error) }
    }
    if (failed) {
      this.retry = setTimeout(() => { void this.flush() }, RETRY_MS).unref()
      return false
    }
    if (this.warned && !this.pending.size && !this.forgetting.size) {
      this.warned = false
      notice("webview-view-states", "saved", "Pending form changes have been saved.")
    }
    return true
  }
}
