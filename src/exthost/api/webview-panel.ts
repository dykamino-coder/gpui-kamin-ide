// Editor-panel construction and lifecycle; the registry owns routing and persistence.
import { EventEmitter } from "./shared.js"
import { splitCreateOptions, viewColumnOf } from "./webview-options.js"
import type { WebviewPostQueue } from "./webview-post-queue.js"
import type { CreateWebviewOptions, PanelControls, PersistedPanel, WebviewOptions } from "./webview-types.js"
import { asWebviewUriFor, resolveRoots, WEBVIEW_CSP_SOURCE } from "./webview-uris.js"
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
  // Track for cross-restart persistence; seed the saved state on restore.
  if (host.workspace.active()) host.panelMeta.set(id, { viewType, title, state: restoreState })
  host.panelProviders.set(id, extensionRoot ?? "anonymous")
  if (ownerExtId !== undefined) host.panelOwner.set(id, ownerExtId)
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
  const webview = {
    get options(): WebviewOptions { return effectiveOptions },
    set options(value: WebviewOptions) {
      if (state.disposed) return
      effectiveOptions = { ...value }
      roots = resolveRoots(value.localResourceRoots, extensionRoot, workspaceRoots())
      broadcast("kamin:webview:options", { id, owner, localResourceRoots: roots.fsPaths })
    },
    get html(): string { return state.html },
    set html(v: string) { if (state.disposed || (state.revision > 0 && state.html === v)) return; state.html = v; broadcast("kamin:webview:html", { id, owner, document: `${owner}:${++state.revision}`, html: v, localResourceRoots: roots.fsPaths }) },
    postMessage: (msg: unknown): Promise<boolean> => {
      // false when the panel can't receive (disposed, or hidden with no
      // retainContextWhenHidden — its iframe is unmounted). A RETAINED hidden
      // panel keeps its iframe mounted, so it still receives: index.d.ts
      // contradicts itself here (postMessage@10018 allows "hidden webviews
      // that set retainContextWhenHidden"; the option note@10076 says never).
      // We follow the postMessage doc, which is what real VS Code does and
      // what retaining is FOR. Views differ (no retained DOM) and refuse.
      if (state.disposed || (!state.visible && !panelOptions.retainContextWhenHidden)) return Promise.resolve(false)
      return enqueuePost(id, msg, owner, `${owner}:${state.revision}`)
    },
    onDidReceiveMessage: recv.event,
    asWebviewUri: asWebviewUriFor(id),
    cspSource: WEBVIEW_CSP_SOURCE,
  }

  const dispose = (): void => {
    if (state.disposed) return
    state.disposed = true
    host.panels.delete(id)
    dropMeta()
    broadcast("kamin:webview:dispose", { id, owner })
    onDispose.fire()
  }

  const panel = {
    webview,
    viewType,
    get title(): string { return state.title },
    set title(v: string) { if (state.disposed) return; state.title = v; updateMeta({ title: v }); broadcast("kamin:webview:title", { id, owner, title: v }) },
    iconPath: undefined as unknown,
    options: panelOptions,
    get viewColumn(): number { return state.viewColumn },
    get active(): boolean { return state.active },
    get visible(): boolean { return state.visible },
    onDidChangeViewState: onViewState.event,
    onDidDispose: onDispose.event,
    reveal: (viewColumn?: number, preserveFocus?: boolean): void => {
      if (state.disposed) return
      if (typeof viewColumn === "number") state.viewColumn = viewColumn
      broadcast("kamin:webview:reveal", { id, owner, viewColumn: state.viewColumn, preserveFocus: preserveFocus ?? false })
    },
    dispose,
  }

  if (state.disposed) { host.panelProviders.delete(id); host.panelOwner.delete(id); return panel }
  host.panels.set(id, {
    owner,
    receiveMessage: (msg) => { recv.fire(msg) },
    hostDispose: dispose,
    setViewState: (active, visible, column) => {
      if (active === state.active && visible === state.visible && (column === undefined || column === state.viewColumn)) return
      if (column !== undefined) state.viewColumn = column
      state.active = active; state.visible = visible
      onViewState.fire({ webviewPanel: panel })
    },
    fireDispose: () => {
      // Renderer-initiated close (user shut the tab): fire onDidDispose
      // WITHOUT re-broadcasting a dispose back to the renderer.
      if (state.disposed) return
      state.disposed = true
      host.posts.purge(owner) // its iframe is already gone — don't broadcast into a dead id
      host.panels.delete(id)
      dropMeta()
      onDispose.fire()
    },
  })

  // Send a serializable payload (raw `options` holds Uri[] roots that don't
  // survive the WS hop): the renderer needs the resolved root fs paths to
  // forward to the Rust resource handler, plus retainContextWhenHidden (B7c-2c).
  broadcast("kamin:webview:create", {
    id, viewType, title, ownerExtId, // ownerExtId → tab icon (renderer)
    owner, provider: extensionRoot ?? "anonymous", kind: "editor", viewColumn: state.viewColumn,
    preserveFocus: typeof showOptions === "object" && showOptions !== null && "preserveFocus" in showOptions && Boolean(showOptions.preserveFocus),
    localResourceRoots: roots.fsPaths,
    retainContextWhenHidden: panelOptions.retainContextWhenHidden ?? false,
    // Seed getState across a cross-restart restore (undefined for fresh panels).
    initialState: restoreState,
  })
  host.persist()
  return panel
}
