// Activation engine (B3). Holds extensions that declare `activationEvents`
// and defers their `activate()` until a matching trigger fires — replacing the
// Phase-A "activate everything at startup" behaviour. The loader registers
// each extension with its (already-normalised) event list and an idempotent
// activate thunk; this class decides WHEN to pull that thunk.
//
// Triggers wired today: `*` / `onStartupFinished` / `workspaceContains:<glob>`
// (at startup) and `onCommand:<id>` (via the registry's missing-command hook).
// `onLanguage` / `onView` / `onUri` / `onWebviewPanel` / … are matched by the
// same `fireEvent` path the moment their subsystems (B5–B7) start firing them.
import { minimatch } from "minimatch"
import { slowActivationStatus, type SlowActivationReport } from "./activation-status.js"
import type { StatusBar } from "./api/status-bar.js"

const STAR = "*"
const WORKSPACE_CONTAINS = "workspaceContains:"
const GLOB_CHARS = ["*", "?", "[", "]", "{", "}"]
// VS Code caps a single activate() at 10s then proceeds; we mirror that so one
// hanging extension can't block startup against the cold-start budget. The
// activation itself is never stopped; past the limit it is reported (H23).
const ACTIVATION_TIMEOUT_MS = 10_000

export interface ActivatableExtension {
  id: string
  /** Normalised activation events (loader expands contributed commands into
   *  synthetic `onCommand:<id>` and maps the legacy empty list to `*`). */
  events: readonly string[]
  /** `extensionDependencies` ids — activated before this extension so it can
   *  read their exports in `activate()`. */
  deps: readonly string[]
  /** Idempotent — performs require + `activate(context)`; a no-op if already
   *  active. Errors are the loader's to surface; we just await. */
  activate: () => Promise<void>
}

/** One registration of an extension and its single activation result. */
interface Slot {
  ext: ActivatableExtension
  /** Set once the activation starts; every later trigger gets the same one. */
  ready?: Promise<void>
}

export class ActivationManager {
  private readonly slots = new Map<string, Slot>()
  /** Activations of unregistered (retired) registrations still running: the
   *  next registration of the same id starts only after its one settles. */
  private readonly retired = new Map<string, Promise<void>>()
  /** Which dependencies each activation is waiting on right now. */
  private readonly waitsFor = new Map<string, Set<string>>()

  /** Shows an activation that outlives the limit until it settles. */
  private readonly reportSlow?: SlowActivationReport

  /** `statusBar`: where a slow activation is shown (none — only logged). */
  constructor(statusBar?: StatusBar) {
    if (statusBar) this.reportSlow = slowActivationStatus(statusBar)
  }

  register(ext: ActivatableExtension): void {
    this.retire(ext.id)
    this.slots.set(ext.id, { ext })
  }

  /** Drop a registration (an extension disabled or uninstalled) so its events
   *  can't trigger it later. An activation already running keeps running; the
   *  loader releases what it produces. */
  unregister(id: string): void {
    this.retire(id)
  }

  private retire(id: string): void {
    const slot = this.slots.get(id)
    this.slots.delete(id)
    const ready = slot?.ready
    if (!ready) return
    const settled = ready.catch(() => undefined)
    this.retired.set(id, settled)
    void settled.then(() => { if (this.retired.get(id) === settled) this.retired.delete(id) })
  }

  /** Activate `*` extensions and any `workspaceContains:<glob|path>` matched
   *  against the workspace file list (workspace-relative POSIX paths).
   *  `onStartupFinished` is intentionally NOT handled here — the loader fires
   *  it separately AFTER this settles, matching VS Code's ordering. */
  async activateStartup(workspaceFiles: readonly string[]): Promise<void> {
    const ready = this.waiting().filter((e) => matchesStartup(e.events, workspaceFiles))
    // Parallel (like VS Code) — a slow/hanging activate must not block the others.
    await Promise.all(ready.map((ext) => this.run(ext.id)))
  }

  /** Fire a discrete activation event (`onCommand:x`, `onLanguage:js`, …).
   *  Activates every still-waiting extension that declared it. */
  async fireEvent(event: string): Promise<void> {
    const ready = this.waiting().filter((e) => e.events.includes(event))
    await Promise.all(ready.map((ext) => this.run(ext.id)))
  }

  private waiting(): ActivatableExtension[] {
    return [...this.slots.values()].filter((s) => !s.ready).map((s) => s.ext)
  }

  /** The activation of the current registration of `id`, started once. */
  private run(id: string): Promise<void> {
    const slot = this.slots.get(id)
    if (!slot) return Promise.resolve()
    slot.ready ??= this.activate(slot)
    return slot.ready
  }

  /** Whether the activation of `from` is (transitively) waiting on `to`. */
  private waitsOn(from: string, to: string, seen = new Set<string>()): boolean {
    if (from === to) return true
    if (seen.has(from)) return false
    seen.add(from)
    for (const next of this.waitsFor.get(from) ?? []) if (this.waitsOn(next, to, seen)) return true
    return false
  }

  private async activate(slot: Slot): Promise<void> {
    const { ext } = slot
    await this.retired.get(ext.id)
    // Dependencies first, so this extension can read their exports — including
    // one another trigger is already activating. A dependency that waits on
    // this extension (a cycle) is not waited for; one that hangs past the
    // activation limit stops blocking, as an activation of its own does.
    const waits = new Set<string>()
    this.waitsFor.set(ext.id, waits)
    try {
      for (const depId of ext.deps) {
        if (this.waitsOn(depId, ext.id)) continue
        waits.add(depId)
        await withTimeout(this.run(depId), ACTIVATION_TIMEOUT_MS, () => {
          console.warn(`dependency ${depId} of ${ext.id} exceeded ${String(ACTIVATION_TIMEOUT_MS)}ms — continuing`)
        })
        waits.delete(depId)
      }
    } finally {
      if (this.waitsFor.get(ext.id) === waits) this.waitsFor.delete(ext.id)
    }
    if (this.slots.get(ext.id) !== slot) return
    const startedAt = Date.now()
    const running = ext.activate()
    await withTimeout(running, ACTIVATION_TIMEOUT_MS, () => {
      console.warn(`activation of ${ext.id} exceeded ${String(ACTIVATION_TIMEOUT_MS)}ms — continuing`)
      const settled = this.reportSlow?.(ext.id, startedAt)
      if (settled) void running.then(settled, settled)
    })
  }
}
/** Race a promise against a timeout; on timeout, log and resolve (the original
 *  keeps running in the background — we just stop blocking startup on it). */
function withTimeout(p: Promise<void>, ms: number, onTimeout: () => void): Promise<void> {
  let timer: ReturnType<typeof setTimeout>
  const t = new Promise<void>((resolve) => {
    timer = setTimeout(() => { onTimeout(); resolve() }, ms)
  })
  return Promise.race([p.finally(() => { clearTimeout(timer) }), t])
}

function matchesStartup(events: readonly string[], files: readonly string[]): boolean {
  for (const e of events) {
    if (e === STAR) return true
    if (e.startsWith(WORKSPACE_CONTAINS) && workspaceContainsMatch(e.slice(WORKSPACE_CONTAINS.length), files)) {
      return true
    }
  }
  return false
}

/** `workspaceContains:` takes a glob OR a bare relative path. VS Code globs
 *  patterns with metacharacters and otherwise checks for plain path existence;
 *  we mirror that against the indexed file list (a bare dir matches anything
 *  under it). Note: paths the index excludes (e.g. `.git`) can't match — a
 *  known approximation of VS Code's direct filesystem probe. */
function workspaceContainsMatch(pattern: string, files: readonly string[]): boolean {
  if (GLOB_CHARS.some((c) => pattern.includes(c))) {
    return files.some((f) => minimatch(f, pattern, { dot: true }))
  }
  return files.some((f) => f === pattern || f.startsWith(`${pattern}/`))
}
