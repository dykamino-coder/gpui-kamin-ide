// A modal of the program whose page is the extension's: `kaminide.window.createModal`.
// The shell frames, places, dims and queues it; here is what the extension holds.
import { EventEmitter } from "./shared.js"
import { splitCreateOptions } from "./webview-options.js"
import { createPage, type PageHost } from "./webview-page.js"
import type { WebviewOptions } from "./webview-types.js"

export interface ModalSize { width: number; height: number }

export interface ModalOptions extends WebviewOptions {
  /** Whether Escape and a click beside it close it. Default true. */
  closable?: boolean
}

/** `closed`: the person closed it. `disposed`: the extension did, or ended.
 *  `unshown`: it left without ever having been seen. */
export type ModalEnd = "closed" | "disposed" | "unshown"

function whole(size: ModalSize): ModalSize {
  const side = (v: unknown): number => {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 1) throw new TypeError("Modal.show: width and height must be positive numbers")
    return Math.ceil(v)
  }
  return { width: side(size.width), height: side(size.height) }
}

export function createModalPage(host: PageHost, id: string, owner: string, viewType: string, title: string,
  options: ModalOptions, extensionRoot: string | undefined, ownerExtId: string) {
  const state = { title, closable: options.closable !== false, size: undefined as ModalSize | undefined, visible: false, seen: false, disposed: false }
  const onDispose = new EventEmitter<ModalEnd>()
  const onVisibility = new EventEmitter<boolean>()
  const { webview, broadcast, received, roots, document } = createPage(host, {
    id, owner, extensionRoot, options: splitCreateOptions(options).webviewOptions,
    disposed: () => state.disposed,
    // Its page lives from the start, unseen: it may measure itself before `show`.
    receives: () => !state.disposed,
  })
  const tell = (next: Partial<typeof state>): void => {
    broadcast("kamin:webview:modal", {
      id, owner, ...state.size, ...next.size, title: next.title ?? state.title, closable: next.closable ?? state.closable,
    })
    Object.assign(state, next)
  }
  const finish = (end: ModalEnd): void => {
    state.disposed = true
    state.visible = false
    host.panels.delete(id)
    host.panelOwner.delete(id)
    onDispose.fire(state.seen ? end : "unshown")
  }

  broadcast("kamin:webview:create", {
    id, viewType, title, ownerExtId, owner, provider: extensionRoot ?? "anonymous",
    kind: "modal", closable: state.closable, localResourceRoots: roots().fsPaths, retainContextWhenHidden: true,
  })
  host.panelOwner.set(id, ownerExtId)
  host.panels.set(id, {
    modal: true,
    owner,
    document,
    receiveMessage: (msg) => { received.fire(msg) },
    viewState: () => ({ active: state.visible, visible: state.visible }),
    setViewState: (_active, visible) => {
      if (state.disposed || visible === state.visible) return
      state.visible = visible
      state.seen ||= visible
      onVisibility.fire(visible)
    },
    hostDispose: () => {
      if (state.disposed) return
      host.posts.purge(owner)
      finish("disposed")
      host.posts.revoke("kamin:webview:dispose", { id, owner })
    },
    fireDispose: () => {
      if (state.disposed) return
      host.posts.purge(owner)
      finish("closed")
    },
  })

  return {
    webview,
    viewType,
    get title(): string { return state.title },
    set title(v: string) {
      if (state.disposed || v === state.title) return
      tell({ title: v })
    },
    get closable(): boolean { return state.closable },
    set closable(v: boolean) {
      if (state.disposed || v === state.closable) return
      tell({ closable: v })
    },
    get visible(): boolean { return state.visible },
    onDidChangeVisibility: onVisibility.event,
    onDidDispose: onDispose.event,
    /** Asks for its turn with the first call; a later one changes its size. */
    show: (size: ModalSize): void => {
      const next = whole(size)
      if (state.disposed || (next.width === state.size?.width && next.height === state.size.height)) return
      tell({ size: next })
    },
    dispose: (): void => {
      if (state.disposed) return
      broadcast("kamin:webview:dispose", { id, owner }, true)
      finish("disposed")
    },
  }
}

export type Modal = ReturnType<typeof createModalPage>
