// Host-wide webview registry: panel lifecycle, persisted state and ordered
// messages between extension APIs and sandboxed renderer documents.
import { randomUUID } from "node:crypto"
import { EventEmitter } from "./shared.js"
import { type ClosedPage, deliverControlFrame, ownMessage } from "./webview-control-frames.js"
import { EarlyViewMessages } from "./webview-early.js"
import { ViewOwnerKey } from "./webview-key.js"
import { createModalPage, type ModalOptions } from "./webview-modal.js"
import { Outdated } from "./webview-outdated.js"
import { acceptSnapshot, deliverInOrder, deliverOwnedMessage, disposeMountedMessage, forgetExtensionViews, registerMountedProvider, resolveMountedProvider } from "./webview-owner.js"
import type { PageHost } from "./webview-page.js"
import { createEditorPanel } from "./webview-panel.js"
import { WebviewPostQueue } from "./webview-post-queue.js"
import { WebviewRestoration, type ChooseLegacyOwner } from "./webview-restoration.js"
import { WebviewStateCache } from "./webview-state-cache.js"
import { refusedLog, transportLog } from "./webview-transport-log.js"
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
  // registered `registerWebviewViewProvider` providers + the ids already
  // resolved (so a re-show doesn't re-run resolve).
  private readonly viewProviders = new Map<string, ViewRegistration>()
  private readonly resolvedViews = new Set<string>()
  private readonly activeViews = new Map<string, string>()
  private readonly mountedViews = new Map<string, boolean>()
  /** Pages whose document sent a closing notice (webview-control-frames.ts). */
  private readonly closedPages = new Map<string, ClosedPage>()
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
  constructor(broadcast: Broadcast, workspaceHost?: WorkspaceRootsHost, store?: WebviewStore, chooseLegacyOwner?: ChooseLegacyOwner) {
    this.posts = new WebviewPostQueue(broadcast)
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

  /** The shell drops its modal queue with the connection. Retire its owners
   * so waiting pages can recover locally and new requests get a new turn. */
  disconnectModals(): void {
    for (const panel of this.panels.values()) if (panel.modal) panel.hostDispose?.()
  }

  /** Start restoration once a renderer connects; retry failed/pending entries. */
  restore(activate?: (viewType: string) => Promise<void>): void {
    this.restoration.restore(activate)
  }


  /** `window.registerWebviewViewProvider(viewId, provider)` — store the provider;
   *  it's invoked when the renderer first shows the view (resolveView). */
  registerWebviewViewProvider(viewId: string, provider: WebviewViewProvider, extensionRoot?: string, extensionId = "", scope?: "window", retained = false): { dispose: () => void } {
    this.workspace.scope(viewId, scope === "window")
    return registerMountedProvider(this.messageOwner(), this.viewOwners, this.mountedViews,
      id => { this.resolveView(id) }, viewId, provider, extensionRoot, extensionId, retained)
  }

  /** Renderer asks to show a webview VIEW (its sidebar body mounted). Resolve it
   *  once: build a webview keyed by `viewId`, call the provider (which sets
   *  `.webview.html`), and route inbound messages/lifecycle via the panels Map. */
  resolveView(viewId: string, snapshot?: { provider: string; state: unknown; hasState?: boolean; project?: string | null; key?: string }, hidden = false): void {
    if (!this.workspace.active()) return
    const registration = this.viewProviders.get(viewId)
    if (!registration) throw new Error(`Webview view provider not registered: ${viewId}`)
    if (hidden || !this.mountedViews.has(viewId)) this.mountedViews.set(viewId, !hidden)
    const stateKey = this.workspace.key(registration.extensionRoot, viewId, registration.extensionId)
    // No Rust snapshot is not a command to erase the provider's saved state.
    const project = this.workspace.projectOf(viewId)
    if (snapshot?.hasState !== false && snapshot?.provider === (registration.extensionRoot ?? "anonymous") && (snapshot.project ?? null) === project && (snapshot.key === undefined || snapshot.key === stateKey)) this.viewStates.set(stateKey, snapshot.state)
    if (!this.resolvedViews.has(stateKey)) registration.generation = randomUUID()
    const identity = { id: viewId, owner: stateKey, extensionId: registration.extensionId, provider: registration.extensionRoot ?? "anonymous", generation: registration.generation, project,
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
    const state = { html: "", visible: this.mountedViews.get(viewId) ?? true, revision: 0, refused: 0 }
    const thisWorkspaceRoots = (): readonly string[] => this.workspace.roots(viewId)
    let viewOptions: WebviewOptions = { localResourceRoots: roots.uris }
    const outdated = new Outdated(
      mark => { broadcast("kamin:webviewView:outdated", { ...identity, mark }) },
      msg => webview.postMessage(msg), isCurrent,
    )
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
      // As a panel (webview-panel.ts): a hidden view takes posts when it is
      // retained, for its page may wait for an answer. One that is closed refuses.
      // Said in the log like the queue's refusals: the first, then at 10, 100...
      postMessage: (msg: unknown): Promise<boolean> => {
        const document = `${identity.generation}:${state.revision}`
        if (isCurrent() && (state.visible || registration.retained)) return enqueuePost(viewId, msg, stateKey, document)
        const refused = ++state.refused
        if (/^10*$/.test(String(refused))) {
          refusedLog(viewId, stateKey, document, isCurrent() ? "view hidden" : "view not current", refused > 1 ? { refused } : {})
        }
        return Promise.resolve(false)
      },
      onDidReceiveMessage: recv.event,
      asWebviewUri: asWebviewUriFor(viewId),
      cspSource: WEBVIEW_CSP_SOURCE,
      get outdated(): boolean { return outdated.get() },
      set outdated(missed: boolean) { if (isCurrent()) outdated.set(missed) },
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
      viewState: () => ({ active: state.visible, visible: state.visible }),
      setViewState: (_active, visible) => {
        this.mountedViews.set(viewId, visible)
        if (visible === state.visible) return
        state.visible = visible
        if (visible) outdated.retry()
        state.refused = 0
        transportLog.warn("[webview] view visibility", JSON.stringify({ view: viewId, document: `${identity.generation}:${state.revision}`, visible }))
        onVisibility.fire()
      },
      fireDispose: () => {
        disposed = true
        outdated.dispose()
        cancelResolve()
        this.closedPages.delete(stateKey)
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
    const [id, owner] = this.newPage(ownerExtId)
    return createEditorPanel(this.pageHost(), id, owner, viewType, title, showOptions, options, extensionRoot, restoreState, ownerExtId)
  }
  createModal(viewType: string, title: string, options: ModalOptions, extensionRoot: string | undefined, ownerExtId: string) {
    return createModalPage(this.pageHost(), ...this.newPage(ownerExtId), viewType, title, options, extensionRoot, ownerExtId)
  }
  private newPage(ownerExtId = "", id = idOf(++this.seq)): [id: string, owner: string] {
    return [id, JSON.stringify(["editor", ownerExtId, this.lifetime, id, true])]
  }
  private pageHost(): PageHost {
    return { posts: this.posts, workspace: this.workspace, panels: this.panels, panelMeta: this.panelMeta,
      panelProviders: this.panelProviders, panelOwner: this.panelOwner, persist: () => { this.persist() } }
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
    const ctx = { panels: this.panels, activeViews: this.activeViews, posts: this.posts,
      replayExtensions: this.replayExtensions, closed: this.closedPages }
    const control = deliverControlFrame(ctx, id, msg, owner)
    if (control !== undefined) return control
    return deliverOwnedMessage(this.messageOwner(), id, ownMessage(ctx, id, msg, owner), owner)
  }
  deliverMessages(id: string, msgs: readonly unknown[], owner?: string): boolean[] {
    return deliverInOrder(msgs, msg => this.deliverMessage(id, msg, owner))
  }
  private messageOwner() { return { workspace: this.workspace, active: this.activeViews, views: this.viewProviders, panels: this.panels, early: this.early } }
  /** The renderer reported the panel's active/visible state changed. */
  updateViewState(id: string, active: boolean, visible: boolean, column?: number): void {
    const key = this.activeViews.get(id) ?? id
    // The shell's word replaces the state a closing notice kept, not the notice:
    // the page of that document may still be the one that speaks next, and only
    // that revives its refused posts. Dropping the notice here left every reply
    // to the reopened page refused (1.0.174 smoke, a cold start's chat).
    for (const closed of [this.closedPages.get(key), this.closedPages.get(this.panels.get(key)?.owner ?? key)]) {
      if (closed) Object.assign(closed, { active, visible })
    }
    this.panels.get(key)?.setViewState(active, visible, column)
  }
  /** The user closed the panel's tab in the renderer. */
  disposeFromRenderer(id: string): void { disposeMountedMessage(this.messageOwner(), this.mountedViews, id) }

  /** Close every panel an extension opened — called when it's disabled so its
   *  webviews don't linger as orphaned, script-running tabs. */
  disposeForExtension(extId: string, extensionRoot?: string, contributedViews: string[] = []): void {
    if (!this.workspace.active()) return
    forgetExtensionViews(extId, extensionRoot, contributedViews, this.viewOwners, this.viewStates, id => {
      this.disposeFromRenderer(id)
      this.viewProviders.delete(id)
    }, id => { this.posts.revoke("kamin:webviewView:forget", { id, extensionId: extId, provider: extensionRoot }) }, this.panels, this.panelOwner)
  }
}
