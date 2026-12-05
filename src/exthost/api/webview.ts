// Host-wide webview registry: panel lifecycle, persisted state and ordered
// messages between extension APIs and sandboxed renderer documents.
import { randomUUID } from "node:crypto"
import { EventEmitter } from "./shared.js"
import { EarlyViewMessages } from "./webview-early.js"
import { splitCreateOptions, viewColumnOf } from "./webview-options.js"
import { acceptSnapshot, deliverOwnedMessage, disposeMountedMessage, forgetExtensionViews, registerMountedProvider, resolveMountedProvider } from "./webview-owner.js"
import { WebviewPostQueue } from "./webview-post-queue.js"
import { WebviewRestoration } from "./webview-restoration.js"
import { WebviewStateCache } from "./webview-state-cache.js"
import type { Broadcast, CreateWebviewOptions, PanelControls, PersistedPanel, ViewRegistration, WebviewOptions, WebviewPanelSerializerLike, WebviewStore, WebviewViewProvider, WorkspaceRootsHost } from "./webview-types.js"
export type { CreateWebviewOptions, PersistedPanel, WebviewOptions, WebviewPanelOptions, WebviewStore } from "./webview-types.js"
import { asWebviewUriFor, resolveRoots, WEBVIEW_CSP_SOURCE } from "./webview-uris.js"
import { WebviewWorkspace } from "./webview-workspace.js"

// NOTE(multi-window): `broadcast` fans out to every connected renderer, so a
// panel renders in all windows. Single-window is the architectural invariant
// today (same as the B5b-2b editor write path); revisit for multi-window.

/** The `webview-${n}` id used as the panel's renderer tab key (`webview://id`). */
const idOf = (n: number): string => `webview-${String(n)}`

export class Webviews {
  private seq = 0
  private readonly lifetime = randomUUID()
  private readonly panels = new Map<string, PanelControls>()
  // B7b: registered `registerWebviewViewProvider` providers + the ids already
  // resolved (so a re-show doesn't re-run resolve).
  private readonly viewProviders = new Map<string, ViewRegistration>()
  private readonly resolvedViews = new Set<string>()
  private readonly activeViews = new Map<string, string>()
  private readonly mountedViews = new Map<string, boolean>()
  // Last html per resolved view → re-sent on a repeat resolveView (reload/remount
  // = empty renderer cache) so the iframe isn't blank.
  private readonly resolvedHtml = new Map<string, { html: string; roots: string[]; revision: number }>()
  // WebviewPanelSerializer: viewType → serializer (+ the owning extension root).
  private readonly restoration: WebviewRestoration
  private readonly restoringIds = new Set<string>()
  private readonly viewStates: WebviewStateCache
  private readonly viewOwners = new Map<string, { extensionId: string; providerPath: string | undefined }>()
  // Live panel metadata for cross-restart persistence (id → {viewType,title,state}).
  private readonly panelMeta = new Map<string, PersistedPanel>()
  // id → owning extension id, so disabling an extension closes its panels.
  private readonly panelOwner = new Map<string, string>()
  private readonly panelProviders = new Map<string, string>()
  // BR-05: messages for a view not resolved (again) yet, see webview-early.ts.
  private readonly early = new EarlyViewMessages()

  // Relay queue for postMessage — coalescing, frame cap, ordering vs other
  // broadcasts, purge-on-close. See webview-post-queue.ts.
  private readonly posts: WebviewPostQueue
  private readonly workspace: WebviewWorkspace

  // workspaceHost is optional so unit tests can `new Webviews(broadcast)`; when
  // absent, default localResourceRoots simply omit the workspace folder. store
  // is optional too (no cross-restart persistence in tests).
  constructor(private readonly broadcast: Broadcast, workspaceHost?: WorkspaceRootsHost, store?: WebviewStore) {
    this.posts = new WebviewPostQueue(broadcast)
    this.workspace = new WebviewWorkspace(workspaceHost, store)
    this.viewStates = new WebviewStateCache(store)
    this.restoration = new WebviewRestoration(this.workspace.load(), (entry, registration) => {
      const id = idOf(this.seq + 1)
      this.restoringIds.add(id)
      const panel = this.createPanel(entry.viewType, entry.title, 1, { enableScripts: true }, registration.extensionRoot, entry.state)
      return { panel, finish: (success) => {
        if (!success) panel.dispose()
        this.restoringIds.delete(id)
        this.persist()
      } }
    })
    this.workspace.listen(() => {
      this.restoration.replace([])
      for (const id of [...this.panelMeta.keys()]) this.panels.get(id)?.hostDispose?.()
      for (const id of [...this.resolvedViews]) this.disposeFromRenderer(id)
      this.mountedViews.clear()
      this.early.clear()
    }, saved => { this.restoration.replace(saved) }, () => { this.persist() })
  }

  dispose(): void {
    this.persist()
    this.viewStates.flush()
    this.workspace.dispose()
    this.restoration.replace([])
    for (const owner of this.activeViews.values()) this.posts.purge(owner)
    for (const id of this.panelMeta.keys()) {
      const owner = this.panels.get(id)?.owner
      if (owner) this.posts.purge(owner)
    }
  }

  flushState(): boolean { return this.viewStates.flush() }

  /** Write all live panels' {viewType,title,state} to disk (best-effort). */
  private persist(): void {
    this.workspace.save([...this.restoration.entries(), ...[...this.panelMeta]
      .filter(([id]) => !this.restoringIds.has(id)).map(([, meta]) => meta)])
  }

  /** `window.registerWebviewPanelSerializer(viewType, serializer)`. */
  registerSerializer(viewType: string, serializer: WebviewPanelSerializerLike, extensionRoot?: string): { dispose: () => void } {
    return this.restoration.register(viewType, serializer, extensionRoot)
  }

  /** Renderer reports a panel's latest getState/setState value → persist it. */
  persistPanelState(id: string, state: unknown, provider?: string, hasState = true, project?: string | null, key?: string): boolean {
    return acceptSnapshot({ workspace: this.workspace, panels: this.panelMeta, providers: this.panelProviders,
      views: this.viewProviders, states: this.viewStates, persist: () => { this.persist() } }, id, state, provider, hasState, project, key)
  }

  /** Start restoration once a renderer connects; retry failed/pending entries. */
  restore(activate?: (viewType: string) => Promise<void>): void {
    this.restoration.restore(activate)
  }


  /** `window.registerWebviewViewProvider(viewId, provider)` — store the provider;
   *  it's invoked when the renderer first shows the view (resolveView). */
  registerWebviewViewProvider(viewId: string, provider: WebviewViewProvider, extensionRoot?: string, extensionId = ""): { dispose: () => void } {
    return registerMountedProvider(this.messageOwner(), this.viewOwners, this.mountedViews,
      id => { this.resolveView(id) }, viewId, provider, extensionRoot, extensionId)
  }

  /** Renderer asks to show a webview VIEW (its sidebar body mounted). Resolve it
   *  once: build a webview keyed by `viewId`, call the provider (which sets
   *  `.webview.html`), and route inbound messages/lifecycle via the panels Map. */
  resolveView(viewId: string, snapshot?: { provider: string; state: unknown; hasState?: boolean; project?: string | null; key?: string }): void {
    if (!this.workspace.active()) return
    const registration = this.viewProviders.get(viewId)
    if (!registration) throw new Error(`Webview view provider not registered: ${viewId}`)
    if (!this.mountedViews.has(viewId)) this.mountedViews.set(viewId, true)
    const stateKey = this.workspace.key(registration.extensionRoot, viewId, registration.extensionId)
    // No Rust snapshot is not a command to erase the provider's saved state.
    if (snapshot?.hasState !== false && snapshot?.provider === (registration.extensionRoot ?? "anonymous") && (snapshot.project ?? null) === this.workspace.project() && (snapshot.key === undefined || snapshot.key === stateKey)) this.viewStates.set(stateKey, snapshot.state)
    if (!this.resolvedViews.has(stateKey)) registration.generation = randomUUID()
    const identity = { id: viewId, owner: stateKey, extensionId: registration.extensionId, provider: registration.extensionRoot ?? "anonymous", generation: registration.generation, project: this.workspace.project() }
    this.posts.broadcastAfterPosts("kamin:webviewView:identity", identity)
    if (this.resolvedViews.has(stateKey)) {
      const c = this.resolvedHtml.get(stateKey) // provider won't re-run → re-send cached html so a reloaded view isn't blank
      if (c) this.posts.broadcastAfterPosts("kamin:webviewView:html", { ...identity, html: c.html, revision: c.revision, document: `${identity.generation}:${c.revision}`, localResourceRoots: c.roots })
      return
    }
    this.resolvedViews.add(stateKey)
    this.activeViews.set(viewId, stateKey)
    const { resolvedHtml } = this
    let disposed = false
    const isCurrent = (): boolean => !disposed && this.workspace.active() && this.workspace.project() === identity.project && this.viewProviders.get(viewId) === registration && this.activeViews.get(viewId) === stateKey && this.resolvedViews.has(stateKey)
    const broadcast = this.posts.broadcastAfterPosts.bind(this.posts) // ordered vs queued posts
    const enqueuePost = this.posts.enqueue.bind(this.posts)
    let roots = resolveRoots(undefined, registration.extensionRoot, this.workspace.roots())
    const recv = new EventEmitter<unknown>()
    const onDispose = new EventEmitter<void>()
    const onVisibility = new EventEmitter<void>()
    const state = { html: "", visible: this.mountedViews.get(viewId) ?? true, revision: 0 }
    const thisWorkspaceRoots = (): readonly string[] => this.workspace.roots()
    let viewOptions: WebviewOptions = { localResourceRoots: roots.uris }
    const webview = {
      get options(): WebviewOptions { return viewOptions },
      set options(value: WebviewOptions) {
        if (!isCurrent()) return
        viewOptions = { ...value }
        roots = resolveRoots(value.localResourceRoots, registration.extensionRoot, thisWorkspaceRoots())
        broadcast("kamin:webviewView:options", { ...identity, localResourceRoots: roots.fsPaths })
      },
      get html(): string { return state.html },
      set html(v: string) {
        if (!isCurrent()) return
        state.html = v
        const revision = ++state.revision
        resolvedHtml.set(stateKey, { html: v, roots: roots.fsPaths, revision })
        broadcast("kamin:webviewView:html", { ...identity, html: v, revision, localResourceRoots: roots.fsPaths, document: `${identity.generation}:${revision}` })
      },
      // d.ts (twice): "You cannot send messages to a hidden webview, even with
      // retainContextWhenHidden enabled" — so a hidden VIEW always refuses.
      postMessage: (msg: unknown): Promise<boolean> =>
        isCurrent() && state.visible ? enqueuePost(viewId, msg, stateKey, `${identity.generation}:${state.revision}`) : Promise.resolve(false),
      onDidReceiveMessage: recv.event,
      asWebviewUri: asWebviewUriFor(viewId),
      cspSource: WEBVIEW_CSP_SOURCE,
    }
    const view = {
      webview,
      get visible(): boolean { return state.visible },
      title: undefined as string | undefined,
      description: undefined as string | undefined,
      badge: undefined as unknown,
      onDidDispose: onDispose.event,
      onDidChangeVisibility: onVisibility.event,
      show: (): void => { if (isCurrent()) broadcast("kamin:webviewView:reveal", { id: viewId, owner: stateKey }) },
    }
    this.panels.set(stateKey, {
      receiveMessage: (msg) => { recv.fire(msg) },
      setViewState: (_active, visible) => {
        this.mountedViews.set(viewId, visible)
        if (visible === state.visible) return
        state.visible = visible
        onVisibility.fire()
      },
      fireDispose: () => {
        disposed = true
        this.posts.purge(stateKey) // renderer already dropped this owner's iframe
        this.panels.delete(stateKey)
        this.resolvedViews.delete(stateKey)
        this.resolvedHtml.delete(stateKey)
        if (this.activeViews.get(viewId) === stateKey) this.activeViews.delete(viewId)
        onDispose.fire()
      },
    })
    resolveMountedProvider(registration.provider, view, this.viewStates.get(stateKey), () => { if (isCurrent()) this.panels.get(stateKey)?.fireDispose() })
    // Legacy renderer messages before registration have no owner. They may be
    // adopted only inside this project; the workspace barrier clears them.
    for (const msg of [...this.early.take(viewId), ...this.early.take(stateKey)]) recv.fire(msg)
  }

  createPanel(viewType: string, title: string, showOptions: unknown, options: CreateWebviewOptions, extensionRoot?: string, restoreState?: unknown, ownerExtId?: string) {
    const id = idOf(++this.seq)
    const owner = JSON.stringify(["editor", ownerExtId ?? "", this.lifetime, id, true])
    // Capture so the panel's closures never depend on `this`. `broadcast` is the
    // ORDERED wrapper: html/title/reveal/dispose must not overtake queued posts.
    const broadcast = this.posts.broadcastAfterPosts.bind(this.posts)
    const enqueuePost = this.posts.enqueue.bind(this.posts)
    // Track for cross-restart persistence; seed the saved state on restore.
    if (this.workspace.active()) this.panelMeta.set(id, { viewType, title, state: restoreState })
    this.panelProviders.set(id, extensionRoot ?? "anonymous")
    if (ownerExtId !== undefined) this.panelOwner.set(id, ownerExtId)
    const updateMeta = (patch: Partial<PersistedPanel>): void => {
      const meta = this.panelMeta.get(id)
      if (meta) { Object.assign(meta, patch); this.persist() }
    }
    const dropMeta = (): void => { this.panelMeta.delete(id); this.panelOwner.delete(id); this.panelProviders.delete(id); this.persist() }
    let roots = resolveRoots(options.localResourceRoots, extensionRoot, this.workspace.roots())
    const recv = new EventEmitter<unknown>()
    const onDispose = new EventEmitter<void>()
    const onViewState = new EventEmitter<unknown>()
    const state = { html: "", title, revision: 0, active: true, visible: true, disposed: !this.workspace.active(), viewColumn: viewColumnOf(showOptions) }
    const { webviewOptions, panelOptions } = splitCreateOptions(options, roots.uris)

    const workspaceRoots = (): readonly string[] => this.workspace.roots()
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
      set html(v: string) { if (state.disposed) return; state.html = v; broadcast("kamin:webview:html", { id, owner, document: `${owner}:${++state.revision}`, html: v, localResourceRoots: roots.fsPaths }) },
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
      this.panels.delete(id)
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

    if (state.disposed) { this.panelProviders.delete(id); this.panelOwner.delete(id); return panel }
    this.panels.set(id, {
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
        this.posts.purge(owner) // its iframe is already gone — don't broadcast into a dead id
        this.panels.delete(id)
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
      preserveFocus: typeof showOptions === "object" && showOptions !== null && "preserveFocus" in showOptions && showOptions.preserveFocus === true,
      localResourceRoots: roots.fsPaths,
      retainContextWhenHidden: panelOptions.retainContextWhenHidden ?? false,
      // Seed getState across a cross-restart restore (undefined for fresh panels).
      initialState: restoreState,
    })
    this.persist()
    return panel
  }

  /** A message the renderer relayed from the iframe → the panel's emitter. */
  deliverMessage(id: string, msg: unknown, owner?: string): void {
    if (msg && typeof msg === "object" && "__kaminAck" in msg && msg.__kaminAck === true) {
      const ack = msg as unknown as { owner: string; document: string; sequence: number; accepted: boolean }
      if (owner === ack.owner && typeof ack.document === "string" && Number.isSafeInteger(ack.sequence)) this.posts.acknowledge(id, ack, ack.accepted === true)
      return
    }
    deliverOwnedMessage(this.messageOwner(), id, msg, owner)
  }
  private messageOwner() { return { workspace: this.workspace, active: this.activeViews, views: this.viewProviders, panels: this.panels, early: this.early } }
  /** The renderer reported the panel's active/visible state changed. */
  updateViewState(id: string, active: boolean, visible: boolean, column?: number): void { this.panels.get(this.activeViews.get(id) ?? id)?.setViewState(active, visible, column) }
  /** The user closed the panel's tab in the renderer. */
  disposeFromRenderer(id: string): void { disposeMountedMessage(this.messageOwner(), this.mountedViews, id) }

  /** Close every panel an extension opened — called when it's disabled so its
   *  webviews don't linger as orphaned, script-running tabs. */
  disposeForExtension(extId: string, extensionRoot?: string, contributedViews: string[] = []): void {
    forgetExtensionViews(extId, extensionRoot, contributedViews, this.viewOwners, this.viewStates, id => {
      this.disposeFromRenderer(id)
      this.viewProviders.delete(id)
    }, id => { this.posts.broadcastAfterPosts("kamin:webviewView:forget", { id, extensionId: extId, provider: extensionRoot }) }, this.panels, this.panelOwner)
  }
}
