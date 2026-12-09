// Extension loader — orchestrates discovery, the `require('vscode')`
// hook, and deferred `activate(context)` for each builtin extension.
// Per-piece concerns live in siblings:
//   - `loader-discovery.ts`   — manifest discovery + main path-traversal guard
//   - `loader-context.ts`     — ExtensionContext + Extension facade builders
//   - `loader-contributes.ts` — applying contributes to the registry
//   - `activation-manager.ts` — WHEN each extension activates
//
// Flow (B3): `prepareAll` does a config-defaults pass, then `prepare`s every
// extension (descriptor + facade + static contributions) WITHOUT running it,
// then activates only startup-triggered ones; the rest stay queued in the
// ActivationManager until their event fires (`onCommand:<id>`, …).
// Current scope: built-in extensions only (`opts.builtinDir`); persistence is
// process-local (globalState/workspaceState are no-ops, pending B9).
import { createRequire } from "node:module"
import type { Disposable, ExtensionDescriptor } from "../api/types.js"
import { ActivationManager } from "./activation-manager.js"
import type { ExtensionFacade } from "./api/types.js"
import { createKaminideApi, type KaminideApi } from "./api-kaminide.js"
<<<<<<< origin/main
import { createVscodeApi } from "./api.js"
import type { VscodeApi } from "./api.js"
import { forgetEsmApi, installEsmVscodeHook, loadExtensionModule } from "./esm-vscode-hook.js"
=======
import { createVscodeApi, type VscodeApi } from "./api.js"
import { installEsmVscodeHook, loadExtensionModule } from "./esm-vscode-hook.js"
>>>>>>> dc5133f79
import { installationIdentity } from "./installation-identity.js"
import {
  makeContext, makeFacade, facadeSetActive, facadeSetExports,
} from "./loader-context.js"
import { applyStaticContributions, applyCommandTitles, contributedWebviewIds } from "./loader-contributes.js"
import {
  discoverExtensions, coerceManifestString, resolveExtensionMain, parseConfigDefaults,
  buildDescriptor, normalizeActivationEvents, findOwningExtension, parseExtensionDependencies, manifestId,
} from "./loader-discovery.js"
import { installVscodeRequireHook } from "./loader-hook.js"
import { installFromDir, uninstallSideloaded, type KnownEntry, type SideloadOps } from "./loader-install.js"
import {
  DEACTIVATE_TIMEOUT_MS, deactivateWithin, disposeQuietly, isRetired, recordActivationFailure, settleWithin, type ExtModule,
} from "./loader-lifetime.js"
import type { LoaderOptions } from "./loader-options.js"
import { evictCommonJs, nextLoad } from "./module-generation.js"

export interface LoadedExtension {
  descriptor: ExtensionDescriptor
  subscriptions: Disposable[]
  facade: ExtensionFacade
  /** Disposables for STATIC contributions (menus/keybindings/views/…) applied
   *  at load — dropped on unload so they don't linger in the snapshot. */
  contributions: Disposable[]
  /** The loaded module — kept so an unload can call `deactivate()`. Set before
   *  `activate` runs, so an unload during activation can deactivate it too. */
  module?: ExtModule
  /** The one activation of this load (each enable or install is a new load). */
  activation?: Promise<void>
  /** Unloaded: whatever its activation still produces is released, not kept. */
  retired?: boolean
  deactivated?: boolean
}

export class ExtensionLoader {
  private readonly requireFromHere = createRequire(import.meta.url)
  private readonly loaded = new Map<string, LoadedExtension>()
  private readonly vscodeCache = new Map<string, VscodeApi>()
  // `kaminide` per extension: its `sessions` stays the ONE shared instance (a
  // reload must not re-subscribe the host bus); only the toast owner namespace
  // differs, so one extension cannot close another's notices.
  private readonly kaminideCache = new Map<string, KaminideApi>()
  private readonly ownerCache = new Map<string, string>()
  private readonly activation: ActivationManager
  private hookInstalled = false
  // Every discovered extension's manifest+path+origin, so a disabled one can be
  // re-prepared on enable without re-scanning disk, and the UI knows whether it's
  // uninstallable (sideloaded) vs built-in.
  private readonly known = new Map<string, KnownEntry>()
  // User-disabled ids (persisted) — skipped at load, listed as enabled:false.
  private readonly disabledIds = new Set<string>()
  // Unloads still releasing their extension: the next load of the same id
  // activates only after its previous copy is deactivated and disposed.
  private readonly teardowns = new Map<string, Promise<void>>()

  // Reserved storage namespace for the host's own state (not a real extension).
  private static readonly CORE_ID = "kaminide.core"
  private static readonly DISABLED_KEY = "disabledExtensions"

  constructor(private readonly opts: LoaderOptions) {
    this.activation = new ActivationManager(opts.statusBar)
    // B3: a contributed command invoked before its extension is active fires
    // `onCommand:<id>`, which activates the owning extension (whose activate()
    // then registers the real handler the registry retries against).
    this.opts.registry.setMissingCommandResolver((id) => this.activation.fireEvent(`onCommand:${id}`))
  }

  installRequireHook(): void {
    if (this.hookInstalled) return
    this.hookInstalled = true
    installVscodeRequireHook((id) => this.requireFromHere(id), (p) => this.resolveApi(p), (p) => this.resolveKaminideApi(p))
    // ESM extensions `import` vscode instead of require'ing it — a separate
    // resolver that re-exports the global namespace api.
    installEsmVscodeHook(parent => this.resolveApi(parent))
  }

  /** The `kaminide` module of the extension that owns `parentPath`. */
  private resolveKaminideApi(parentPath: string): KaminideApi {
    const extId = findOwningExtension(parentPath, this.ownerCache) ?? "unknown"
    let api = this.kaminideCache.get(extId)
    if (!api) {
      api = createKaminideApi(this.opts.sessionsApi, this.opts.showMessage, this.opts.closeMessages, extId)
      this.kaminideCache.set(extId, api)
    }
    return api
  }

  /** Cached per-extension `vscode` api for the module at `parentPath`. */
  private resolveApi(parentPath: string): VscodeApi {
    const extId = findOwningExtension(parentPath, this.ownerCache) ?? "unknown"
    let api = this.vscodeCache.get(extId)
    if (!api) {
      // Pass ONLY the NsHooks fields (not LoaderOptions' builtinDir/storage/
      // sessionsApi) — explicit so a new NsHooks field fails to compile until
      // it's wired here, rather than silently leaking a LoaderOptions value.
      const { registry, emitNotification, showMessage, showInputBox, showQuickPick, showOpenDialog, showSaveDialog, openExternal, readClipboard, emitOutputEvent, writeClipboard, workspaceHost, languageFeatures, diagnostics, webviews, treeViews, fileDecorations, statusBar } = this.opts
      api = createVscodeApi({ registry, emitNotification, showMessage, showInputBox, showQuickPick, showOpenDialog, showSaveDialog, openExternal, readClipboard, emitOutputEvent, writeClipboard, listExtensions: () => this.listFacades(), workspaceHost, languageFeatures, diagnostics, webviews, treeViews, fileDecorations, statusBar }, extId)
      this.vscodeCache.set(extId, api)
    }
    return api
  }

  /** Discovery + static contributions + config defaults + `prepare()` for every
   *  enabled extension. FAST (no `activate()` calls) — returns the descriptor
   *  list immediately so the UI shows the extension list + contributed
   *  commands/views/themes without waiting on the slow activation pass. The
   *  caller runs `activateStartup()` afterwards (in the background). */
  prepareAll(): ExtensionDescriptor[] {
    this.installRequireHook()
    // Restore the user's disabled set so those extensions stay unloaded.
    const saved = this.opts.storage.globalGet(ExtensionLoader.CORE_ID, ExtensionLoader.DISABLED_KEY)
    if (Array.isArray(saved)) for (const id of saved) if (typeof id === "string") this.disabledIds.add(id)
    // Built-ins first, then sideloaded (.vsix/folder) from the user dir. A
    // sideloaded id with the same key as a built-in overrides it (later wins).
    const discovered = [
      ...discoverExtensions(this.opts.builtinDir).map((d) => ({ ...d, builtin: true })),
      ...discoverExtensions(this.opts.userExtDir).map((d) => ({ ...d, builtin: false })),
    ]
    // Remember every discovered extension (so a disabled one can be re-prepared
    // on enable) and its origin.
    for (const { manifest, path, builtin } of discovered) this.known.set(manifestId(manifest), { manifest, path, builtin })
    const enabled = discovered.filter(({ manifest }) => !this.disabledIds.has(manifestId(manifest)))
    // Register every ENABLED extension's contributed configuration defaults
    // BEFORE any activate(): VS Code parses all static contributions up front, so
    // an extension reading `getConfiguration` at activation sees the full
    // default set (its own and others'). Disabled extensions contribute nothing.
    for (const { manifest } of enabled) {
      const defaults = parseConfigDefaults(manifest)
      if (Object.keys(defaults).length > 0) this.opts.workspaceHost.config.registerDefaults(defaults)
    }
    // Prepare each enabled extension (descriptor + facade + static contributions),
    // deferring `activate()` to the activation engine.
    for (const { manifest, path, builtin } of enabled) this.prepare(manifest, path, builtin)
    return this.list()
  }


  /** Build the descriptor/facade and apply STATIC contributions (views,
   *  containers, themes — visible without activation), then either mark a
   *  declarative-only extension active or queue it for lazy activation. */
  private prepare(manifest: Record<string, unknown>, extPath: string, builtin: boolean): void {
    const id = manifestId(manifest)
    const descriptor = buildDescriptor(id, manifest, extPath, builtin, false, true)
    const facade = makeFacade(descriptor, extPath, manifest)
    const contributions = applyStaticContributions(this.opts.registry, manifest, extPath)
    // The subscriptions container exists before `activate` runs, so whatever
    // the extension registers is owned by this load even if activation fails
    // or the extension is unloaded meanwhile.
    const entry: LoadedExtension = { descriptor, subscriptions: [], facade, contributions }
    this.loaded.set(id, entry)

    const mainRel = coerceManifestString(manifest.main)
    if (!mainRel) {
      // Declarative-only (themes/grammars) — no code to run, active now.
      descriptor.active = true
      facadeSetActive(facade, true)
      return
    }
    const mainPath = resolveExtensionMain(extPath, mainRel)
    if (!mainPath) {
      descriptor.activationError = `manifest.main "${mainRel}" escapes ${extPath}`
      console.error(`KaminIDE: refusing to load ${id} — ${descriptor.activationError}`)
      return
    }
    this.activation.register({
      id,
      events: normalizeActivationEvents(manifest),
      deps: parseExtensionDependencies(manifest),
      activate: () => (entry.activation ??= this.activateOne(entry, manifest, extPath, mainPath)),
    })
  }

  /** Run one load's `activate(context)`. A failure rolls back what it
   *  registered; a result that arrives after the load was unloaded is released. */
  private async activateOne(entry: LoadedExtension, manifest: Record<string, unknown>, extPath: string, mainPath: string): Promise<void> {
    const id = entry.descriptor.id
    await this.teardowns.get(id)
    if (entry.retired || entry.descriptor.active) return
    let exports: unknown
    try {
      let identity: Promise<string | undefined> | undefined
      this.opts.webviews.setInstallation(id, () => identity ??= installationIdentity(extPath))
      // ESM extensions load via import(); CJS via require — see loadExtensionModule.
      // This load runs the files on disk now, not a previous load's modules.
      evictCommonJs(this.requireFromHere.cache, extPath)
      const ext = await loadExtensionModule(mainPath, manifest, (p) => this.requireFromHere(p), nextLoad()) as ExtModule
      entry.module = ext
      const context = makeContext(extPath, entry.subscriptions, entry.facade, this.opts.storage, this.opts.env, id)
      if (typeof ext.activate === "function") exports = await Promise.resolve(ext.activate(context))
    } catch (err) {
      delete entry.module
      disposeQuietly(id, entry.subscriptions.splice(0))
      if (isRetired(entry)) return
      this.opts.registry.disposeCommandsFrom(id)
      recordActivationFailure(entry.descriptor, err, this.opts.emitNotification)
      return
    }
    if (isRetired(entry)) {
      await this.release(entry)
      return
    }
    entry.descriptor.active = true
    facadeSetActive(entry.facade, true)
    facadeSetExports(entry.facade, exports)
    applyCommandTitles(this.opts.registry, manifest)
  }

  /** Deactivate a load once and dispose its subscriptions. */
  private async release(entry: LoadedExtension): Promise<void> {
    const id = entry.descriptor.id
    if (entry.module && !entry.deactivated) {
      entry.deactivated = true
      await deactivateWithin(id, entry.module, (this.opts.deactivateTimeoutMs ?? DEACTIVATE_TIMEOUT_MS))
    }
    disposeQuietly(id, entry.subscriptions.splice(0))
  }

  async unloadAll(): Promise<void> {
    const unloads = [...this.loaded.keys()].map((id) => this.unloadOne(id))
    // Drop cached api shims + owner lookups so a re-load yields fresh
    // `extensions.all` closures rather than serving stale facades.
    this.vscodeCache.clear()
    this.ownerCache.clear()
    await Promise.all(unloads)
  }

  /** Enable or disable an extension at runtime — no app restart. Disabling
   *  deactivates it and disposes all its contributions live; enabling re-prepares
   *  + activates it. The choice persists across restarts. */
  async setExtensionEnabled(id: string, enabled: boolean): Promise<void> {
    if (enabled) {
      if (!this.disabledIds.has(id)) return
      this.disabledIds.delete(id)
      this.persistDisabled()
      const k = this.known.get(id)
      if (!k) return
      const defaults = parseConfigDefaults(k.manifest)
      if (Object.keys(defaults).length > 0) this.opts.workspaceHost.config.registerDefaults(defaults)
      this.prepare(k.manifest, k.path, k.builtin)
      // Activate it if its triggers say so (idempotent for the already-active rest).
      await this.activateStartup()
    } else {
      if (this.disabledIds.has(id)) return
      this.disabledIds.add(id)
      this.persistDisabled()
      await this.unloadOne(id)
    }
  }

  /** Tear one extension down: deactivate it (waiting up to the deadline),
   *  dispose its subscriptions, static contributions and commands (which
   *  removes its commands/views/providers live), and drop its cached api so a
   *  later enable rebuilds fresh. The load is retired at once; the returned
   *  promise settles when its resources are released. */
  private unloadOne(id: string): Promise<void> {
    const ext = this.loaded.get(id)
    if (!ext) {
      // Uninstalling a disabled extension must also forget its persisted views.
      this.opts.webviews.disposeForExtension(id, this.known.get(id)?.path, this.contributedWebviews(id))
      return this.teardowns.get(id) ?? Promise.resolve()
    }
    ext.retired = true
    this.loaded.delete(id)
    forgetEsmApi(this.vscodeCache.get(id))
    this.vscodeCache.delete(id)
    for (const [path, owner] of this.ownerCache) if (owner === id) this.ownerCache.delete(path)
    this.activation.unregister(id)
    const teardown = this.tearDown(ext, this.teardowns.get(id))
    this.teardowns.set(id, teardown)
    void teardown.then(() => { if (this.teardowns.get(id) === teardown) this.teardowns.delete(id) })
    return teardown
  }

  private async tearDown(ext: LoadedExtension, previous: Promise<void> | undefined): Promise<void> {
    const id = ext.descriptor.id
    await previous
    // An activation still running gets the same deadline as `deactivate`;
    // if it finishes later, activateOne releases its result itself.
    if (ext.activation) await settleWithin(ext.activation, (this.opts.deactivateTimeoutMs ?? DEACTIVATE_TIMEOUT_MS))
    await this.release(ext)
    disposeQuietly(id, ext.contributions)
    // The next load of this root requires its files afresh (H29).
    this.opts.registry.disposeCommandsFrom(id)
    evictCommonJs(this.requireFromHere.cache, ext.descriptor.extensionPath)
    this.opts.webviews.disposeForExtension(id, ext.descriptor.extensionPath, this.contributedWebviews(id))
  }
  private persistDisabled(): void {
    this.opts.storage.globalUpdate(ExtensionLoader.CORE_ID, ExtensionLoader.DISABLED_KEY, [...this.disabledIds])
  }

  /** Loaded (enabled) descriptors + a stub for each disabled-but-known one so
   *  the UI can list them and offer to re-enable. */
  list(): ExtensionDescriptor[] {
    const out = [...this.loaded.values()].map((l) => l.descriptor)
    for (const id of this.disabledIds) {
      const k = this.known.get(id)
      if (k) out.push(buildDescriptor(id, k.manifest, k.path, k.builtin, false, false))
    }
    return out
  }

  contributedWebviews(id: string): string[] { return contributedWebviewIds(this.known.get(id)?.manifest) }

  /** Public-shape Extension list — what `vscode.extensions.all` returns. */
  listFacades(): readonly ExtensionFacade[] {
    return [...this.loaded.values()].map((l) => l.facade)
  }

  /** Install (or reinstall) a sideloaded extension already extracted at `extDir`,
   *  live (see loader-install.ts). */
  installFromDir(extDir: string): Promise<ExtensionDescriptor> {
    return installFromDir(this.sideloadOps(), extDir)
  }

  /** Uninstall a sideloaded extension live; resolves its dir to delete once
   *  the extension is released. */
  uninstall(id: string): Promise<string> {
    return uninstallSideloaded(this.sideloadOps(), id)
  }

  /** The narrow capability loader-install.ts operates over. */
  private sideloadOps(): SideloadOps {
    return {
      loaded: this.loaded,
      known: this.known,
      registerDefaults: (v) => { this.opts.workspaceHost.config.registerDefaults(v) },
      prepare: (m, p, b) => { this.prepare(m, p, b) },
      unload: (id) => this.unloadOne(id),
      clearDisabled: (id) => { if (this.disabledIds.delete(id)) this.persistDisabled() },
      activate: () => this.activateStartup(),
    }
  }

  /** Activate any extension waiting on `onLanguage:<id>` — fired when a document
   *  of that language opens (many language extensions — redhat.java, angular,
   *  fwcd.kotlin — activate on their language, not workspaceContains). */
  activateByLanguage(languageId: string): Promise<void> { return this.activation.fireEvent(`onLanguage:${languageId}`) }

  activateByWebviewPanel(viewType: string): Promise<void> { return this.activation.fireEvent(`onWebviewPanel:${viewType}`) }

  /** Run the activation pass. `*` and `onStartupFinished` fire IMMEDIATELY and
   *  do NOT wait for the workspace listing: extensions that activate on those
   *  events (claude-bridge and its webview views among them) have nothing to do
   *  with the file list, while `listFiles()` on a huge root (a home directory)
   *  can take minutes — that used to leave the Bridge panels stuck on their
   *  placeholders and the extension `idle` forever.
   *  `workspaceContains:<glob>` genuinely needs the listing, so it runs in the
   *  background once files arrive; `activateStartup` is idempotent (`run`
   *  removes from `pending` before awaiting), so the second pass only picks up
   *  what the first one could not match. */
  async activateStartup(): Promise<void> {
    await this.activation.activateStartup([])
    await this.activation.fireEvent("onStartupFinished")
    void this.opts.workspaceHost
      .listFiles()
      .then((entries) => this.activation.activateStartup(entries.map((f) => f.rel)))
      .catch(() => { /* listing is best-effort: it only gates workspaceContains */ })
  }
}
