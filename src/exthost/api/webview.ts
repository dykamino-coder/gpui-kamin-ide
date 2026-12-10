// Host-wide webview registry: panel lifecycle, persisted state and ordered
// messages between extension APIs and sandboxed renderer documents.
import { randomUUID } from "node:crypto"
import { EventEmitter } from "./shared.js"
import { EarlyViewMessages } from "./webview-early.js"
import { ViewOwnerKey } from "./webview-key.js"
import { acceptSnapshot, deliverOwnedMessage, disposeMountedMessage, forgetExtensionViews, registerMountedProvider, resolveMountedProvider } from "./webview-owner.js"
import { createEditorPanel } from "./webview-panel.js"
import { WebviewPostQueue } from "./webview-post-queue.js"
import { WebviewRestoration, type ChooseLegacyOwner } from "./webview-restoration.js"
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

/** The extension that owns a view or editor page, from its owner key. */
function ownerExtension(owner: string | undefined): string {
  if (!owner) return ""
  const view = ViewOwnerKey.parse(owner)
  if (view) return view.extensionId
  try {
    const editor: unknown = JSON.parse(owner)
    return Array.isArray(editor) && editor[0] === "editor" && typeof editor[1] === "string" ? editor[1] : ""
  } catch { return "" }
}

export class Webviews {
  private seq = 0
  private readonly lifetime = randomUUID()
  private readonly installations = new Map<string, string | (() => Promise<string | undefined>)>()
  setInstallation(extensionId: string, identity: string | (() => Promise<string | undefined>) | undefined): void {
    if (identity === undefined) this.installations.delete(extensionId)
    else this.installations.set(extensionId, identity)
  }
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
  constructor(private readonly broadcast: Broadcast, workspaceHost?: WorkspaceRootsHost, store?: WebviewStore, chooseLegacyOwner?: ChooseLegacyOwner) {
    this.posts = new WebviewPostQueue((channel, payload) => {
      const data = payload as { extensionId?: string; installation?: unknown }
      const identity = data.extensionId ? this.installations.get(data.extensionId) : undefined
      if (typeof identity === "function" && ["kamin:webviewView:identity", "kamin:webviewView:html"].includes(channel)) {
        return identity().then(installation => broadcast(channel, { ...data, installation }))
      }
      return broadcast(channel, payload)
    })
    this.workspace = new WebviewWorkspace(workspaceHost, store)
    this.viewStates = new WebviewStateCache(store)
    this.restoration = new WebviewRestoration(this.workspace.load(), (entry, registration) => {
      const id = idOf(this.seq + 1)
      this.restoringIds.add(id)
      const panel = this.createPanel(entry.viewType, entry.title, 1, { enableScripts: true }, registration.extensionRoot, entry.state, registration.extensionId)
      return { panel, finish: (success) => {
        if (!success) this.panels.get(id)?.hostDispose?.()
        this.restoringIds.delete(id)
        this.persist()
      } }
    }, chooseLegacyOwner)
    this.workspace.listen(() => {
      this.restoration.replace([])
      for (const id of [...this.panelMeta.keys()]) this.panels.get(id)?.hostDispose?.()
      // A window view's page outlives the folder: it stays resolved and mounted,
      // and its extension re-reads the folder's data itself.
      const folderOwned = (key: string): boolean => !this.workspace.isWindow(ViewOwnerKey.parse(key)?.viewId ?? key)
      for (const id of [...this.resolvedViews]) if (folderOwned(id)) this.disposeFromRenderer(id)
      for (const id of [...this.mountedViews.keys()]) if (folderOwned(id)) this.mountedViews.delete(id)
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
  registerSerializer(viewType: string, serializer: WebviewPanelSerializerLike, extensionRoot?: string, extensionId?: string): { dispose: () => void } {
    return this.restoration.register(viewType, serializer, extensionRoot, extensionId)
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
  registerWebviewViewProvider(viewId: string, provider: WebviewViewProvider, extensionRoot?: string, extensionId = "", scope?: "window"): { dispose: () => void } {
    this.workspace.scope(viewId, scope === "window")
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
    const project = this.workspace.projectOf(viewId)
    if (snapshot?.hasState !== false && snapshot?.provider === (registration.extensionRoot ?? "anonymous") && (snapshot.project ?? null) === project && (snapshot.key === undefined || snapshot.key === stateKey)) this.viewStates.set(stateKey, snapshot.state)
    if (!this.resolvedViews.has(stateKey)) registration.generation = randomUUID()
    const installation = this.installations.get(registration.extensionId)
    const identity = { id: viewId, owner: stateKey, extensionId: registration.extensionId, provider: registration.extensionRoot ?? "anonymous", generation: registration.generation, installation: typeof installation === "string" ? installation : undefined, project,
      ...(this.workspace.isWindow(viewId) ? { scope: "window" } : {}) }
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
    let cancelResolve = (): void => { /* set once the provider is called */ }
    const isCurrent = (): boolean => !disposed && this.workspace.active() && this.workspace.projectOf(viewId) === identity.project && this.viewProviders.get(viewId) === registration && this.activeViews.get(viewId) === stateKey && this.resolvedViews.has(stateKey)
    const broadcast = this.posts.broadcastAfterPosts.bind(this.posts) // ordered vs queued posts
    const enqueuePost = this.posts.enqueue.bind(this.posts)
    let roots = resolveRoots(undefined, registration.extensionRoot, this.workspace.roots(viewId))
    const recv = new EventEmitter<unknown>()
    const onDispose = new EventEmitter<void>()
    const onVisibility = new EventEmitter<void>()
    const state = { html: "", visible: this.mountedViews.get(viewId) ?? true, revision: 0 }
    const thisWorkspaceRoots = (): readonly string[] => this.workspace.roots(viewId)
    let viewOptions: WebviewOptions = { localResourceRoots: roots.uris }
    const webview = {
      get options(): WebviewOptions { return viewOptions },
      set options(value: WebviewOptions) {
        if (!isCurrent()) return
        const next = resolveRoots(value.localResourceRoots, registration.extensionRoot, thisWorkspaceRoots())
        broadcast("kamin:webviewView:options", { ...identity, localResourceRoots: next.fsPaths })
        viewOptions = { ...value }
        roots = next
      },
      get html(): string { return state.html },
      set html(v: string) {
        if (!isCurrent() || (state.revision > 0 && state.html === v)) return
        const revision = state.revision + 1
        broadcast("kamin:webviewView:html", { ...identity, html: v, revision, localResourceRoots: roots.fsPaths, document: `${identity.generation}:${revision}` })
        state.html = v; state.revision = revision
        resolvedHtml.set(stateKey, { html: v, roots: roots.fsPaths, revision })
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
      document: () => `${identity.generation}:${state.revision}`,
      receiveMessage: (msg) => { recv.fire(msg) },
      setViewState: (_active, visible) => {
        this.mountedViews.set(viewId, visible)
        if (visible === state.visible) return
        state.visible = visible
        onVisibility.fire()
      },
      fireDispose: () => {
        disposed = true
        cancelResolve()
        this.posts.purge(stateKey) // renderer already dropped this owner's iframe
        this.panels.delete(stateKey)
        this.resolvedViews.delete(stateKey)
        this.resolvedHtml.delete(stateKey)
        if (this.activeViews.get(viewId) === stateKey) this.activeViews.delete(viewId)
        onDispose.fire()
      },
    })
    cancelResolve = resolveMountedProvider(registration.provider, view, this.viewStates.get(stateKey), () => { if (isCurrent()) this.panels.get(stateKey)?.fireDispose() })
    // Legacy renderer messages before registration have no owner. They may be
    // adopted only inside this project; the workspace barrier clears them.
    for (const msg of [...this.early.take(viewId), ...this.early.take(stateKey)]) recv.fire(msg)
  }

  createPanel(viewType: string, title: string, showOptions: unknown, options: CreateWebviewOptions, extensionRoot?: string, restoreState?: unknown, ownerExtId?: string) {
    const id = idOf(++this.seq)
    const owner = JSON.stringify(["editor", ownerExtId ?? "", this.lifetime, id, true])
    return createEditorPanel({ posts: this.posts, workspace: this.workspace, panels: this.panels,
      panelMeta: this.panelMeta, panelProviders: this.panelProviders, panelOwner: this.panelOwner,
      persist: () => { this.persist() } }, id, owner, viewType, title, showOptions, options, extensionRoot, restoreState, ownerExtId)
  }

  /** Extensions whose package.json declares `kaminWebviewReplay`: frames their
   *  pages sent before a restart and the host never answered reach them again. */
  private readonly replayExtensions = new Set<string>()
  setReplay(extensionId: string, replay: boolean): void {
    if (replay) this.replayExtensions.add(extensionId)
    else this.replayExtensions.delete(extensionId)
  }

  /** A message the renderer relayed from the iframe → the panel's emitter. */
  deliverMessage(id: string, msg: unknown, owner?: string): boolean {
    if (msg && typeof msg === "object" && "__kaminReplayed" in msg && msg.__kaminReplayed === true) {
      // Answered either way: the shell replays a frame once and forgets it.
      if (!this.replayExtensions.has(ownerExtension(owner))) return true
    }
    if (msg && typeof msg === "object" && "__kaminClosing" in msg && msg.__kaminClosing === true) {
      const closing = msg as { document?: unknown }
      if (!owner || typeof closing.document !== "string") return false
      const editor = this.panels.get(id)
      const current = editor?.owner === owner ? editor :
        this.activeViews.get(id) === owner ? this.panels.get(owner) : undefined
      if (!current || current.document?.() !== closing.document) return false
      // The page goes: nothing more is posted to it, and its extension sees it hidden
      // now rather than through refused deliveries.
      this.posts.failDocument(owner, closing.document)
      current.setViewState?.(false, false)
      return true
    }
    if (msg && typeof msg === "object" && "__kaminAck" in msg && msg.__kaminAck === true) {
      const ack = msg as unknown as { owner: string; document: string; sequence: number; accepted: unknown }
      if (owner !== ack.owner || typeof ack.document !== "string" || !Number.isSafeInteger(ack.sequence)) return false
      this.posts.acknowledge(id, ack, ack.accepted === true)
      return true
    }
    if (msg && typeof msg === "object" && "__kaminTransportFailed" in msg && msg.__kaminTransportFailed === true) {
      const failure = msg as { document?: unknown }
      if (!owner || typeof failure.document !== "string") return false
      // Failure is a document-scoped control, never an early user message.
      // Validate before mutating the queue: a late old notice must neither
      // fail the replacement nor clear its already terminal failure marker.
      const editor = this.panels.get(id)
      const current = editor?.owner === owner ? editor :
        this.activeViews.get(id) === owner ? this.panels.get(owner) : undefined
      if (!current || current.document?.() !== failure.document) return false
      if (!this.posts.failDocument(owner, failure.document)) return true
    }
    return deliverOwnedMessage(this.messageOwner(), id, msg, owner)
  }
  private messageOwner() { return { workspace: this.workspace, active: this.activeViews, views: this.viewProviders, panels: this.panels, early: this.early } }
  /** The renderer reported the panel's active/visible state changed. */
  updateViewState(id: string, active: boolean, visible: boolean, column?: number): void { this.panels.get(this.activeViews.get(id) ?? id)?.setViewState(active, visible, column) }
  /** The user closed the panel's tab in the renderer. */
  disposeFromRenderer(id: string): void { disposeMountedMessage(this.messageOwner(), this.mountedViews, id) }

  /** Close every panel an extension opened — called when it's disabled so its
   *  webviews don't linger as orphaned, script-running tabs. */
  disposeForExtension(extId: string, extensionRoot?: string, contributedViews: string[] = []): void {
    this.installations.delete(extId)
    forgetExtensionViews(extId, extensionRoot, contributedViews, this.viewOwners, this.viewStates, id => {
      this.disposeFromRenderer(id)
      this.viewProviders.delete(id)
    }, id => { this.posts.revoke("kamin:webviewView:forget", { id, extensionId: extId, provider: extensionRoot }) }, this.panels, this.panelOwner)
  }
}
