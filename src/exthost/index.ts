// Extension-host child entry. The Rust/GPUI shell starts the Node kamin-host
// parent, which forks this child over Node IPC. This module owns the extension
// registry and loader.
import type { Notification } from "../api/types.js"
import { Diagnostics } from "./api/diagnostics.js"
import { FileDecorations } from "./api/file-decorations.js"
import { LanguageFeatures } from "./api/language-features.js"
import { SessionsApi } from "./api/sessions.js"
import { StatusBar } from "./api/status-bar.js"
import { TreeViews } from "./api/tree-views.js"
import { Webviews } from "./api/webview.js"
import type { ExtHost, StartOptions } from "./exthost-contract.js"
import { ExtensionLoader } from "./loader.js"
import { registerLspCommands } from "./lsp-commands.js"
import { Registry } from "./registry.js"
import { setRevealBroadcast } from "./view-reveal.js"
export type { ExtHost } from "./exthost-contract.js"

// Stays `async` (stable boundary callers `await`); extension activation now runs
// in the BACKGROUND (deferred), so the body itself no longer awaits anything.
// eslint-disable-next-line @typescript-eslint/require-await -- async contract is intentional; activation is deferred
export async function startExtHost(opts: StartOptions): Promise<ExtHost> {
  const registry = new Registry()
  const languageFeatures = new LanguageFeatures()
  setRevealBroadcast(opts.broadcast)
  const diagnostics = new Diagnostics(opts.broadcast)
  const webviews = new Webviews(opts.broadcast, opts.workspaceHost, opts.webviewStore, async (entry, owners) => {
    const selected = await opts.showQuickPick(owners.map(label => ({ label })), {
      title: `Restore saved panel: ${entry.title}`,
      placeHolder: "Choose the extension allowed to receive this saved panel and its state",
    })
    return selected?.[0] === undefined ? undefined : owners[selected[0]]
  })
  const treeViews = new TreeViews(opts.broadcast)
  const fileDecorations = new FileDecorations(opts.broadcast)
  const statusBar = new StatusBar(opts.broadcast)
  const sessionsApi = new SessionsApi(opts.sessionsHost)
  const emitNotification = (n: { severity: "info" | "warning" | "error"; message: string }) => {
    const payload: Notification = { ...n, timestamp: Date.now() }
    opts.broadcast("kamin:notification:show", payload)
  }
  const loader = new ExtensionLoader({
    builtinDir: opts.builtinDir,
    userExtDir: opts.userExtDir,
    registry,
    emitNotification,
    showMessage: opts.showMessage,
    closeMessages: opts.closeMessages,
    showInputBox: opts.showInputBox,
    showQuickPick: opts.showQuickPick,
    showOpenDialog: opts.showOpenDialog,
    showSaveDialog: opts.showSaveDialog,
    openExternal: opts.openExternal,
    readClipboard: opts.readClipboard,
    readClipboardFiles: opts.readClipboardFiles,
    emitOutputEvent: opts.emitOutputEvent,
    writeClipboard: (text: string) => { opts.broadcast("kamin:clipboard:write", text); },
    workspaceHost: opts.workspaceHost,
    storage: opts.storage,
    languageFeatures,
    diagnostics,
    webviews,
    treeViews,
    fileDecorations,
    statusBar,
    sessionsApi,
  })

  // Canonical VS Code workbench command IDs (per
  // research/vscode-extension-api/16-open-questions-resolved.md §1).
  // Marketplace extensions reference these by literal string —
  // `commands.executeCommand("workbench.action.toggleSidebarVisibility")`
  // is one of the most-used patterns. Lock at the unprefixed name.
  registry.registerCommand("workbench.action.showCommands", () => {
    opts.broadcast("kamin:command-palette:open", null)
  }, { title: "Show All Commands", category: "View" })

  registry.registerCommand("workbench.action.toggleAuxiliaryBar", () => {
    opts.broadcast("kamin:layout:toggle", "auxiliaryBar")
  }, { title: "Toggle Auxiliary Bar", category: "View" })

  registry.registerCommand("workbench.action.togglePanel", () => {
    opts.broadcast("kamin:layout:toggle", "panel")
  }, { title: "Toggle Panel", category: "View" })

  registry.registerCommand("workbench.action.toggleSidebarVisibility", () => {
    opts.broadcast("kamin:layout:toggle", "primarySideBar")
  }, { title: "Toggle Primary Side Bar", category: "View" })

  // Reload the renderer (full re-init). Extensions prompt this after install/update.
  registry.registerCommand("workbench.action.reloadWindow", () => {
    opts.broadcast("kamin:window:reload", null)
  }, { title: "Reload Window", category: "Developer" })

  registry.registerCommand("kaminide.openTextLocation", (location: unknown) => {
    const MAX_EDITOR_COORDINATE = 0xffffffff
    if (!location || typeof location !== "object") return false
    const { path, line, column } = location as Record<string, unknown>
    if (typeof path !== "string" || !path || ![line, column].every(
      value => typeof value === "number" && Number.isInteger(value) && value > 0 && value <= MAX_EDITOR_COORDINATE,
    )) return false
    opts.broadcast("kamin:editor:openLocation", { path, line, column })
    return true
  })

  // VS Code's built-in "Reveal in File Explorer": extensions call it with a Uri.
  // The shell shows the path; a refusal reaches the caller as a rejection.
  registry.registerCommand("revealFileInOS", async (arg: unknown) => {
    const u = arg as { fsPath?: string; path?: string } | string | undefined
    const p = typeof u === "string" ? u : (u?.fsPath ?? u?.path)
    if (!p) throw new Error("revealFileInOS: a file URI is required")
    await opts.revealPath(p)
  }, { title: "Reveal in File Explorer", category: "File" })

  // Return the command result before asking the supervisor to restart.
  registry.registerCommand("workbench.action.restartExtensionHost", () => {
    opts.broadcast("kamin:exthost:restarting", null)
    setImmediate(() => { opts.requestRestart?.() })
  }, { title: "Restart Extension Host", category: "Developer" })

  // `setContext` (B4) — extensions set context keys via
  // `commands.executeCommand("setContext", key, value)` to drive `when`
  // clauses on their own menus/views.
  registry.registerCommand("setContext", (key, value) => {
    registry.setContext(String(key), value)
  }, { title: "Set Context", category: "Developer" })

  // Built-in commands extensions fire-and-forget at activation for UI we don't
  // implement yet (Testing UI, …). VS Code ships these, so their absence is our
  // gap — registering no-ops keeps activate() from throwing "command not found".
  // Add ids here as host.log surfaces them. (e.g. Shopify.ruby-lsp #23)
  for (const id of ["testing.clearTestResults"]) {
    registry.registerCommand(id, () => undefined)
  }

  // `vscode.execute*Provider` commands — the claude-bridge VSIX's MCP LSP tools
  // (LspHover/LspDefinition/LspReferences) route through these to reach the live
  // language providers hosted here.
  registerLspCommands(registry, languageFeatures, opts.workspaceHost)

  // Push registry updates to the renderer — COALESCED. Activation registers
  // hundreds of commands/menus/keybindings per extension, each firing onUpdate;
  // broadcasting the full (growing) snapshot per item was O(n²) structured-clone
  // over IPC at every boot. A 0ms timer collapses each burst into one snapshot.
  let broadcastPending: ReturnType<typeof setTimeout> | null = null
  const subUpdate = registry.onUpdate(() => {
    if (broadcastPending) return
    broadcastPending = setTimeout(() => {
      broadcastPending = null
      opts.broadcast("kamin:registry:update", registry.snapshot())
    }, 0)
  })

  // Host services are wired; from here on an uncaught error is an extension's,
  // not ours — let crash-containment contain it instead of respawning.
  opts.onHostReady?.()

  // Discover + prepare extensions (descriptors + static contributions: commands,
  // views, themes, grammars, languages). FAST — no `activate()` yet. Returning
  // here lets the child register its invoke handler + signal ready immediately,
  // so the renderer shows the extension list + contributions at once instead of
  // waiting on the slow activation pass (gitlens/gopls/volar startup).
  loader.prepareAll()
  // Fire `onLanguage:<id>` when a document of that language opens (and for any
  // already open) — language extensions like redhat.java / angular / fwcd.kotlin
  // activate on their language, not workspaceContains. Deduped: idempotent + no
  // log spam. (workspaceContains/* activation is the startup pass below.)
  const firedLangs = new Set<string>()
  const fireLang = (languageId: string): void => {
    if (languageId && languageId !== "plaintext" && !firedLangs.has(languageId)) {
      firedLangs.add(languageId)
      void loader.activateByLanguage(languageId)
    }
  }
  opts.workspaceHost.documents.onDidOpen((d) => { fireLang(d.languageId) })
  for (const d of opts.workspaceHost.documents.list()) fireLang(d.languageId)
  // Activation runs in the BACKGROUND; extensions flip to active + stream their
  // runtime contributions via registry broadcasts, and we re-announce the list
  // when the pass settles so the UI refreshes active states.
  void (async () => {
    await loader.activateStartup()
    const descriptors = loader.list()
    console.info(`KaminIDE: activated ${descriptors.filter((d) => d.active).length}/${descriptors.length} extensions`)
    for (const d of descriptors) {
      if (!d.active && d.activationError) console.error(`  ✗ ${d.id}: ${d.activationError.split("\n")[0]}`)
      else if (d.active) console.info(`  ✓ ${d.id}@${d.version}`)
      else console.info(`  ⏳ ${d.id}@${d.version} (deferred)`)
    }
    opts.broadcast("kamin:extensions:changed", { activated: true })
    opts.onStarted?.()
  })()

  const langOf = (uri: string): string => opts.workspaceHost.documents.get(uri)?.languageId ?? "plaintext"
  return {
    snapshot: () => registry.snapshot(),
    executeCommand: (id, ...args) => registry.executeCommand(id, ...args),
    listExtensions: () => loader.list(),
    setExtensionEnabled: async (id, enabled) => {
      await loader.setExtensionEnabled(id, enabled)
      await opts.webviewStore.confirmChanges?.()
      opts.broadcast("kamin:extensions:changed", { id, enabled })
    },
    installExtension: async (extDir) => {
      const descriptor = await loader.installFromDir(extDir)
      await opts.webviewStore.confirmChanges?.()
      opts.broadcast("kamin:extensions:changed", { id: descriptor.id, enabled: true })
      return descriptor
    },
    uninstallExtension: async (id) => {
      const dir = await loader.uninstall(id)
      await opts.webviewStore.confirmChanges?.()
      opts.broadcast("kamin:extensions:changed", { id, enabled: false })
      return dir
    },
    provideCompletionItems: (uri, line, character, triggerKind, triggerCharacter) =>
      languageFeatures.provideCompletionItems(uri, langOf(uri), line, character, triggerKind, triggerCharacter),
    provideHover: (uri, line, character) =>
      languageFeatures.provideHover(uri, langOf(uri), line, character),
    provideDefinition: (uri, line, character) =>
      languageFeatures.provideDefinition(uri, langOf(uri), line, character),
    provideDocumentFormattingEdits: (uri, options) =>
      languageFeatures.provideDocumentFormattingEdits(uri, langOf(uri), options),
    provideReferences: (uri, line, character, includeDeclaration) =>
      languageFeatures.provideReferences(uri, langOf(uri), line, character, includeDeclaration),
    provideDocumentHighlights: (uri, line, character) =>
      languageFeatures.provideDocumentHighlights(uri, langOf(uri), line, character),
    provideFoldingRanges: (uri) =>
      languageFeatures.provideFoldingRanges(uri, langOf(uri)),
    provideDeclaration: (uri, line, character) =>
      languageFeatures.provideDeclaration(uri, langOf(uri), line, character),
    provideTypeDefinition: (uri, line, character) =>
      languageFeatures.provideTypeDefinition(uri, langOf(uri), line, character),
    provideImplementation: (uri, line, character) =>
      languageFeatures.provideImplementation(uri, langOf(uri), line, character),
    provideSignatureHelp: (uri, line, character, triggerCharacter) =>
      languageFeatures.provideSignatureHelp(uri, langOf(uri), line, character, triggerCharacter),
    provideDocumentSymbols: (uri) => languageFeatures.provideDocumentSymbols(uri, langOf(uri)),
    provideDocumentLinks: (uri) => languageFeatures.provideDocumentLinks(uri, langOf(uri)),
    provideInlayHints: (uri, sl, sc, el, ec) => languageFeatures.provideInlayHints(uri, langOf(uri), sl, sc, el, ec),
    provideSelectionRanges: (uri, positions) => languageFeatures.provideSelectionRanges(uri, langOf(uri), positions),
    provideCodeLenses: (uri) => languageFeatures.provideCodeLenses(uri, langOf(uri)),
    provideDocumentColors: (uri) => languageFeatures.provideDocumentColors(uri, langOf(uri)),
    provideColorPresentations: (uri, color, range) => languageFeatures.provideColorPresentations(uri, langOf(uri), color, range),
    provideRename: (uri, line, character, newName) => languageFeatures.provideRename(uri, langOf(uri), line, character, newName),
    provideCodeActions: (uri, range) => languageFeatures.provideCodeActions(uri, langOf(uri), range),
    provideDocumentSemanticTokens: (uri) => languageFeatures.provideDocumentSemanticTokens(uri, langOf(uri)),
    provideWorkspaceSymbols: (query) => languageFeatures.provideWorkspaceSymbols(query),
    webviewMessage: (id, msg, owner) => webviews.deliverFromShell(id, msg, owner),
    webviewMessages: (id, msgs, owner) => webviews.deliverMessages(id, msgs, owner),
    webviewViewState: (id, active, visible, column) => { webviews.updateViewState(id, active, visible, column) },
    webviewDisposed: (id) => { webviews.disposeFromRenderer(id) },
    resolveWebviewView: (viewId, snapshot, hidden) => { webviews.resolveView(viewId, snapshot, hidden) },
    restoreWebviews: () => { webviews.restore(type => loader.activateByWebviewPanel(type)) },
    webviewPersistState: (id, state, provider, hasState, project, owner) => {
      const editor = webviews.isPanel(id)
      if (!webviews.persistPanelState(id, state, provider, hasState, project, owner)) return false
      // Only a published snapshot may retire the shell's replayable copy.
      return opts.webviewStore.confirmState?.(editor) ?? true
    },
    flushWebviewState: () => webviews.flushState(),
    treeGetChildren: (viewId, handle) => treeViews.getChildren(viewId, handle),
    treeReportSelection: (viewId, handles) => { treeViews.reportSelection(viewId, handles) },
    treeReportExpansion: (viewId, handle, expanded) => { treeViews.reportExpansion(viewId, handle, expanded) },
    treeReportVisibility: (viewId, visible) => { treeViews.reportVisibility(viewId, visible) },
    treeReportCheckbox: (viewId, handle, state) => { treeViews.reportCheckbox(viewId, handle, state) },
    treeHasDnd: (viewId) => treeViews.hasDnd(viewId),
    treeHandleDrag: (viewId, sourceHandles) => treeViews.handleDrag(viewId, sourceHandles),
    treeHandleDrop: (viewId, targetHandle) => treeViews.handleDrop(viewId, targetHandle),
    treeGetMeta: (viewId) => treeViews.getMeta(viewId),
    fileDecoration: (fsPath) => fileDecorations.provide(fsPath),
    statusBarSnapshot: () => statusBar.snapshot(),
    diagnosticsSnapshot: () => diagnostics.snapshotDtos(),
    shutdown() {
      // A process exit must preserve panel restoration data. Uninstalling
      // contributions would also forget the extension's saved views.
      try { webviews.dispose() } catch (error) { console.warn("Panel shutdown failed", error) }
      return loader.shutdown()
    },
    dispose() {
      webviews.dispose()
      subUpdate.dispose()
      sessionsApi.dispose()
      void loader.unloadAll()
    },
  }
}
