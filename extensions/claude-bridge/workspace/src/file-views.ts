import { randomUUID } from 'node:crypto'
import { FileWatches } from './file-watches.js'
import { SharedWatches } from './shared-watches.js'
import type { ClientView } from './protocol.js'
import type { FilePanelState } from '@kamin/bridge-contracts/file-panel-state'

interface FileView {
  id: string
  sockets: Set<ClientView>
  watches: FileWatches
  panel?: FilePanelState
}

/** Logical views survive detach; pages retain only an opaque re-attachment ID. */
export class FileViews {
  private views = new Map<string, FileView>()
  /** Native watches, shared by every view that looks at the same folder. */
  readonly watches = new SharedWatches()
  constructor(private onError: (error: Error) => void) {}

  private create(previous?: FileView): FileView {
    // A duplicate inherits the still-open page's ID. It needs an independent
    // copy, even when older duplicates have occupied every recovery slot.
    const full = this.views.size >= 32
    const oldest = full ? [...this.views.values()].find(view => !view.sockets.size) : undefined
    if (full && !oldest) throw new Error('Host file-view limit (32); close another page to free a view')
    const sockets = new Set<ClientView>()
    const view: FileView = { id: randomUUID(), sockets,
      watches: new FileWatches({ async postMessage(frame) {
        await Promise.all([...sockets].map(socket => socket.postMessage(frame)))
        return sockets.size > 0
      } }, this.onError, this.watches) }
    try {
      if (previous) {
        view.panel = previous.panel && structuredClone(previous.panel)
        const paths = previous.watches.paths()
        for (const path of paths.files) view.watches.receive('file-viewer:watch', path)
        for (const path of paths.trees) view.watches.receive('file-tree:watch', path)
      }
    } catch (error) { view.watches.dispose(); throw error }
    // A failed copy must not cost another page its saved view.
    if (oldest) {
      oldest.watches.dispose()
      this.views.delete(oldest.id)
    }
    this.views.set(view.id, view)
    return view
  }

  attach(socket: ClientView, id?: unknown): FileView {
    // A new document with no remembered ID adopts the most recent detached
    // view. A second concurrent page gets independent subscriptions copied
    // from the current host view, so unwatch cannot cancel the first page.
    const remembered = typeof id === 'string' ? this.views.get(id) : undefined
    const previous = remembered ?? [...this.views.values()].at(-1)
    let view = remembered?.sockets.size ? undefined : remembered
    if (!view && !remembered) view = [...this.views.values()].reverse().find(candidate => candidate.sockets.size === 0)
    if (!view) view = this.create(previous)
    try { view.watches.resume() }
    catch (error) {
      view.watches.suspend()
      throw error
    }
    view.sockets.add(socket)
    return view
  }

  /** A page leaves its view; with no page left the view stops watching. */
  detach(view: FileView, socket: ClientView): void {
    view.sockets.delete(socket)
    if (view.sockets.size !== 0) return
    view.watches.suspend()
    // Map order tracks detach order. Never resurrect a view during clear().
    if (this.views.delete(view.id)) this.views.set(view.id, view)
  }

  clear(): void {
    for (const view of this.views.values()) view.watches.dispose()
    this.views.clear()
    this.watches.clear()
  }
}
