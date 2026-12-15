import { statSync } from 'node:fs'
import { basename, dirname, resolve } from 'node:path'
import { fileText, readContainerFile } from './file-operations.js'
import type { ClientView } from './protocol.js'
import type { SharedWatches } from './shared-watches.js'

export const FILE_SENDS = Object.freeze([
  'file-viewer:watch', 'file-viewer:unwatch', 'file-tree:watch', 'file-tree:unwatch',
] as const)

interface Subscription {
  path: string
  tree: boolean
  /** Releases the shared native watch; absent while nobody looks. */
  release?: () => void
  timer?: ReturnType<typeof setTimeout>
  active: boolean
  reading: boolean
  dirty: boolean
}

/** Host-owned logical-view subscriptions, independent of socket lifetime.
 *  While the view has no page the subscriptions are kept as a description
 *  only: no native watch, no reads. A returning page gets fresh snapshots. */
export class FileWatches {
  private files = new Map<string, Subscription>()
  private trees = new Map<string, Subscription>()
  private disposed = false
  private suspended = true
  private generation = 0

  constructor(private view: ClientView, private onError: (error: Error) => void, private shared: SharedWatches) {}

  /** No page looks at this view: close its native watches, keep the paths. */
  suspend(): void {
    if (this.suspended || this.disposed) return
    this.suspended = true
    this.generation++
    for (const subscription of [...this.files.values(), ...this.trees.values()]) this.unwatch(subscription)
  }

  /** A page looks again: watch every remembered path. */
  resume(): void {
    if (!this.suspended || this.disposed) return
    this.suspended = false
    // Folders may have disappeared while offline. A stale subscription must
    // not strand the attaching socket or prevent other paths from resuming.
    for (const subscriptions of [this.files, this.trees]) {
      for (const [path, subscription] of subscriptions) {
        try { this.watch(subscription) }
        catch (error) {
          this.remove(subscriptions, path)
          this.onError(error instanceof Error ? error : new Error(String(error)))
        }
      }
    }
  }

  paths(): { files: string[]; trees: string[] } {
    return { files: [...this.files.keys()], trees: [...this.trees.keys()] }
  }

  /** Fresh reads only, targeted to the attaching page; never replay mutations. */
  async snapshot(view: ClientView): Promise<void> {
    const generation = this.generation
    const current = () => generation === this.generation && !this.disposed && !this.suspended
    for (const [path, subscription] of this.files) {
      if (!current()) return
      try {
        const { bytes, mtimeMs } = await readContainerFile(path)
        if (current() && subscription.active) await view.postMessage({ kind: 'event',
          channel: 'file-viewer:external-change', args: [{ path, content: fileText(bytes), mtimeMs }] })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && current() && subscription.active) {
          this.onError(error instanceof Error ? error : new Error(String(error)))
        }
      }
    }
    for (const path of this.trees.keys()) {
      if (!current()) return
      await view.postMessage({ kind: 'event', channel: 'file-tree:change',
        args: [{ root: path, changedDir: path, resync: true }] })
    }
  }

  receive(channel: string, path: string): void {
    if (this.disposed) throw new Error('File view disposed')
    const tree = channel.startsWith('file-tree:')
    const subscriptions = tree ? this.trees : this.files
    if (channel.endsWith(':unwatch')) { this.remove(subscriptions, path); return }
    if (subscriptions.has(path)) return
    if (subscriptions.size >= (tree ? 8 : 64)) throw new Error('File watch subscription limit')
    const subscription: Subscription = { path, tree, active: true, reading: false, dirty: false }
    if (!this.suspended) this.watch(subscription)
    subscriptions.set(path, subscription)
  }

  private watch(subscription: Subscription): void {
    const { path, tree } = subscription
    if (tree && !statSync(path).isDirectory()) throw new Error('File tree watch requires a directory')
    const subscriptions = tree ? this.trees : this.files
    // Watching the parent keeps a file subscription alive across atomic saves.
    const dir = tree ? path : dirname(path)
    const target = tree ? '' : basename(path)
    const folded = process.platform === 'win32' ? target.toLowerCase() : undefined
    subscription.release = this.shared.acquire(dir, tree, name => {
      if (this.disposed || !subscription.active || !subscription.release) return
      if (tree) {
        const changed = name === null ? undefined : resolve(dir, name)
        this.post(subscription, 'file-tree:change', { root: path, changedDir: changed ? dirname(changed) : path, changedPath: changed })
      } else {
        // Non-recursive parent events already carry a basename.
        if (name !== null && name !== target && (folded === undefined || name.toLowerCase() !== folded)) return
        subscription.dirty = true
        if (subscription.timer) clearTimeout(subscription.timer)
        subscription.timer = setTimeout(() => {
          subscription.timer = undefined
          void this.refresh(subscription, path)
        }, 40)
        subscription.timer.unref()
      }
    }, error => {
      if (!subscription.active || this.disposed) return
      subscription.release = undefined
      this.remove(subscriptions, path)
      this.onError(error)
    })
  }

  private unwatch(subscription: Subscription): void {
    subscription.release?.()
    subscription.release = undefined
    if (subscription.timer) clearTimeout(subscription.timer)
    subscription.timer = undefined
    subscription.dirty = false
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    for (const [path] of this.files) this.remove(this.files, path)
    for (const [path] of this.trees) this.remove(this.trees, path)
  }

  private remove(subscriptions: Map<string, Subscription>, path: string): void {
    const subscription = subscriptions.get(path)
    if (!subscription) return
    subscription.active = false
    this.unwatch(subscription)
    subscriptions.delete(path)
  }

  private post(subscription: Subscription, channel: string, value: unknown): void {
    if (!subscription.active || this.disposed) return
    void this.view.postMessage({ kind: 'event', channel, args: [value] }).catch(error => {
      if (subscription.active && !this.disposed) this.onError(error instanceof Error ? error : new Error(String(error)))
    })
  }

  private async refresh(subscription: Subscription, path: string): Promise<void> {
    if (subscription.reading || !subscription.active || !subscription.release || this.disposed) return
    subscription.reading = true
    try {
      while (subscription.dirty && subscription.active && subscription.release !== undefined && !this.disposed) {
        subscription.dirty = false
        const generation = this.generation
        try {
          const { bytes, mtimeMs } = await readContainerFile(path)
          if (generation !== this.generation || !subscription.active) continue
          this.post(subscription, 'file-viewer:external-change', { path, content: fileText(bytes), mtimeMs })
        } catch (error) {
          // A rename/unlink has no text content. Never replace an unsaved editor
          // with fabricated empty bytes; the parent watch observes recreation.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && generation === this.generation && subscription.active && !this.disposed) {
            this.onError(error instanceof Error ? error : new Error(String(error)))
          }
        }
      }
    } finally { subscription.reading = false }
  }
}
