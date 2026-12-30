// Editor-panel construction and lifecycle; the registry owns routing and persistence.
import { EventEmitter } from "./shared.js"
import { splitCreateOptions, viewColumnOf } from "./webview-options.js"
import { createPage, type PageHost } from "./webview-page.js"
import type { CreateWebviewOptions, PersistedPanel } from "./webview-types.js"

export function createEditorPanel(host: PageHost, id: string, owner: string, viewType: string, title: string,
  showOptions: unknown, options: CreateWebviewOptions, extensionRoot?: string, restoreState?: unknown, ownerExtId?: string) {
  const updateMeta = (patch: Partial<PersistedPanel>): void => {
    const meta = host.panelMeta.get(id)
    if (meta) { Object.assign(meta, patch); host.persist() }
  }
  const dropMeta = (): void => { host.panelMeta.delete(id); host.panelOwner.delete(id); host.panelProviders.delete(id); host.persist() }
  const onDispose = new EventEmitter<void>()
  const onViewState = new EventEmitter<unknown>()
  const state = { title, active: true, visible: true, disposed: !host.workspace.active(), viewColumn: viewColumnOf(showOptions) }
  const { webviewOptions, panelOptions } = splitCreateOptions(options)
  const { webview, broadcast, received, roots, document } = createPage(host, {
    id, owner, extensionRoot, options: webviewOptions,
    disposed: () => state.disposed,
    // A panel can't receive while it is hidden without retainContextWhenHidden: its
    // iframe is unmounted. A RETAINED hidden panel keeps its iframe mounted, so it
    // still receives: index.d.ts contradicts itself here (postMessage@10018 allows
    // "hidden webviews that set retainContextWhenHidden"; the option note@10076 says
    // never). We follow the postMessage doc, which is what real VS Code does and what
    // retaining is FOR.
    receives: () => !state.disposed && (state.visible || panelOptions.retainContextWhenHidden === true),
  })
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
    localResourceRoots: roots().fsPaths,
    retainContextWhenHidden: panelOptions.retainContextWhenHidden ?? false,
    initialState: restoreState,
  })
  host.panelMeta.set(id, { extensionId: ownerExtId ?? "", viewType, title, state: restoreState })
  host.panelProviders.set(id, extensionRoot ?? "anonymous")
  if (ownerExtId !== undefined) host.panelOwner.set(id, ownerExtId)
  host.panels.set(id, {
    owner,
    document,
    receiveMessage: (msg) => { received.fire(msg) },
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
