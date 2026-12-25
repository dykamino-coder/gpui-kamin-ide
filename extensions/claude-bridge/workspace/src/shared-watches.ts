import { watch, type FSWatcher } from 'node:fs'

type Listener = (name: string | null) => void
type ErrorListener = (error: Error) => void

interface Entry {
  watcher: FSWatcher
  listeners: Set<Listener>
  errors: Set<ErrorListener>
}

/** One native watch per folder (and recursion) for every file view that
 *  looks at it. The watch closes when its last listener goes. */
export class SharedWatches {
  private entries = new Map<string, Entry>()

  /** Native watches open now. */
  get size(): number {
    return this.entries.size
  }

  acquire(dir: string, recursive: boolean, listener: Listener, onError: ErrorListener): () => void {
    const key = `${recursive ? 'tree' : 'dir'}:${dir}`
    let entry = this.entries.get(key)
    if (!entry) {
      const created: Entry = {
        watcher: watch(dir, { recursive, persistent: false }, (_event, name) => {
          for (const each of [...created.listeners]) each(name === null ? null : String(name))
        }),
        listeners: new Set(),
        errors: new Set(),
      }
      created.watcher.on('error', error => {
        if (this.entries.get(key) !== created) return
        this.entries.delete(key)
        created.watcher.close()
        for (const each of [...created.errors]) each(error)
      })
      this.entries.set(key, created)
      entry = created
    }
    const owner = entry
    owner.listeners.add(listener)
    owner.errors.add(onError)
    return () => {
      owner.listeners.delete(listener)
      owner.errors.delete(onError)
      if (owner.listeners.size || this.entries.get(key) !== owner) return
      this.entries.delete(key)
      owner.watcher.close()
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) entry.watcher.close()
    this.entries.clear()
  }
}
