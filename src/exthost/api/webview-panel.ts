// Editor-panel construction and lifecycle; the registry owns routing and persistence.
import { EventEmitter } from "./shared.js"
import { splitCreateOptions, viewColumnOf } from "./webview-options.js"
import type { WebviewPostQueue } from "./webview-post-queue.js"
import type { CreateWebviewOptions, PanelControls, PersistedPanel, WebviewOptions } from "./webview-types.js"
import { asWebviewUriFor, resolveRoots, WEBVIEW_CSP_SOURCE } from "./webview-uris.js"
import { WithheldPosts } from "./webview-withheld.js"
import type { WebviewWorkspace } from "./webview-workspace.js"

interface PanelHost {
  posts: WebviewPostQueue
  workspace: WebviewWorkspace
  panels: Map<string, PanelControls>
  panelMeta: Map<string, PersistedPanel>
  panelProviders: Map<string, string>
  panelOwner: Map<string, string>
  persist: () => void
}

export function createEditorPanel(host: PanelHost, id: string, owner: string, viewType: string, title: string,
  showOptions: unknown, options: CreateWebviewOptions, extensionRoot?: string, restoreState?: unknown, ownerExtId?: string) {
  // Capture so the panel's closures never depend on `this`. `broadcast` is the
  // ORDERED wrapper: html/title/reveal/dispose must not overtake queued posts.
  const broadcast = host.posts.broadcastAfterPosts.bind(host.posts)
  const enqueuePost = host.posts.enqueue.bind(host.posts)
  const updateMeta = (patch: Partial<PersistedPanel>): void => {
    const meta = host.panelMeta.get(id)
    if (meta) { Object.assign(meta, patch); host.persist() }
  }
  const dropMeta = (): void => { host.panelMeta.delete(id); host.panelOwner.delete(id); host.panelProviders.delete(id); host.persist() }
  let roots = resolveRoots(options.localResourceRoots, extensionRoot, host.workspace.roots())
  const recv = new EventEmitter<unknown>()
  const onDispose = new EventEmitter<void>()
  const onViewState = new EventEmitter<unknown>()
  const state = { html: "", title, revision: 0, active: true, visible: true, disposed: !host.workspace.active(), viewColumn: viewColumnOf(showOptions) }
  const { webviewOptions, panelOptions } = splitCreateOptions(options, roots.uris)

  const workspaceRoots = (): readonly string[] => host.workspace.roots()
  let effectiveOptions = webviewOptions
  const withheld = new WithheldPosts((channel, payload) => { host.posts.revoke(channel, payload) }, id, owner)
  const webview = {
    get options(): WebviewOptions { return effectiveOptions },
    set options(value: WebviewOptions) {
      if (state.disposed) return
      const next = resolveRoots(value.localResourceRoots, extensionRoot, workspaceRoots())
      broadcast("kamin:webview:options", { id, owner, localResourceRoots: next.fsPaths })
      effectiveOptions = { ...value }
      roots = next
    },
    get html(): string { return state.html },
    set html(v: string) {
      if (state.disposed || (state.revision > 0 && state.html === v)) return
      broadcast("kamin:webview:html", { id, owner, document: `${owner}:${state.revision + 1}`, html: v, localResourceRoots: roots.fsPaths })
      state.html = v; state.revision++
    },
    postMessage: (msg: unknown): Promise<boolean> => {
      // false when the panel can't receive (disposed, or hidden with no
      // retainContextWhenHidden — its iframe is unmounted). A RETAINED hidden
      // panel keeps its iframe mounted, so it still receives: index.d.ts
      // contradicts itself here (postMessage@10018 allows "hidden webviews
      // that set retainContextWhenHidden"; the option note@10076 says never).
      // We follow the postMessage doc, which is what real VS Code does and
      // what retaining is FOR. Views differ (no retained DOM) and refuse.
      if (state.disposed) return Promise.resolve(false)
      if (!state.visible && !panelOptions.retainContextWhenHidden) { withheld.note(); return Promise.resolve(false) }
      return enqueuePost(id, msg, owner, `${owner}:${state.revision}`)
    },
    onDidReceiveMessage: recv.event,
    asWebviewUri: asWebviewUriFor(id),
    cspSource: WEBVIEW_CSP_SOURCE,
  }

  const finishDispose = (): void => {
    state.disposed = true
    host.panels.delete(id)
    dropMeta()
    onDispose.fire()
  }
  const dispose = (): void => {
    if (state.disposed) return
    broadcast("kamin:webview:dispose", { id, owner })
    finishDispose()
  }

  const panel = {
    webview,
    viewType,
    get title(): string { return state.title },
    set title(v: string) {
      if (state.disposed) return
      broadcast("kamin:webview:title", { id, owner, title: v })
      state.title = v; updateMeta({ title: v })
    },
    iconPath: undefined as unknown,
    options: panelOptions,
    get viewColumn(): number { return state.viewColumn },
    get active(): boolean { return state.active },
    get visible(): boolean { return state.visible },
    onDidChangeViewState: onViewState.event,
    onDidDispose: onDispose.event,
    reveal: (viewColumn?: number, preserveFocus?: boolean): void => {
      if (state.disposed) return
      const column = typeof viewColumn === "number" ? viewColumn : state.viewColumn
      broadcast("kamin:webview:reveal", { id, owner, viewColumn: column, preserveFocus: preserveFocus ?? false })
      state.viewColumn = column
    },
    dispose,
  }

  if (state.disposed) return panel
  // Admission precedes registry/persistence mutation, including panel creation.
  broadcast("kamin:webview:create", {
    id, viewType, title, ownerExtId, owner,
    provider: extensionRoot ?? "anonymous", kind: "editor", viewColumn: state.viewColumn,
    preserveFocus: typeof showOptions === "object" && showOptions !== null && "preserveFocus" in showOptions && Boolean(showOptions.preserveFocus),
    localResourceRoots: roots.fsPaths,
    retainContextWhenHidden: panelOptions.retainContextWhenHidden ?? false,
    initialState: restoreState,
  })
  host.panelMeta.set(id, { extensionId: ownerExtId ?? "", viewType, title, state: restoreState })
  host.panelProviders.set(id, extensionRoot ?? "anonymous")
  if (ownerExtId !== undefined) host.panelOwner.set(id, ownerExtId)
  host.panels.set(id, {
    owner,
    document: () => `${owner}:${state.revision}`,
    receiveMessage: (msg) => { recv.fire(msg) },
    hostDispose: () => {
      if (state.disposed) return
      // Revocation must free capacity even if normal publication is saturated.
      host.posts.purge(owner)
      finishDispose()
      host.posts.revoke("kamin:webview:dispose", { id, owner })
    },
    viewState: () => ({ active: state.active, visible: state.visible }),
    setViewState: (active, visible, column) => {
      if (active === state.active && visible === state.visible && (column === undefined || column === state.viewColumn)) return
      if (column !== undefined) state.viewColumn = column
      if (visible !== state.visible) withheld.reset()
      state.active = active; state.visible = visible
      onViewState.fire({ webviewPanel: panel })
    },
    fireDispose: () => {
      // Renderer-initiated close (user shut the tab): fire onDidDispose
      // WITHOUT re-broadcasting a dispose back to the renderer.
      if (state.disposed) return
      host.posts.purge(owner)
      finishDispose()
    },
  })

  host.persist()
  return panel
}
