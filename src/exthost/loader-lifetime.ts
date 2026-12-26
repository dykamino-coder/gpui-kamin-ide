// What the loader does with an extension's activation result: describe a
// failure, dispose what it registered, and call `deactivate` within a deadline.
import type { Disposable, ExtensionDescriptor } from "../api/types.js"

export interface ExtModule {
  activate?: (ctx: unknown) => unknown
  deactivate?: () => unknown
}

/** Default wait for an extension's `deactivate()` on disable or uninstall. */
export const DEACTIVATE_TIMEOUT_MS = 5_000

/** Extensions can `throw` ANYTHING — undefined (golang.Go), a plain object with
 *  a `message` (redhat.java's "needs a JDK"), a string. Reading `.stack` off a
 *  non-object would crash the handler and abort the whole load. */
export function describeActivationError(err: unknown): string {
  if (err instanceof Error) return err.stack ?? err.message
  if (typeof err === "object" && err !== null && "message" in err) return String(err.message)
  return String(err)
}

/** Record a failed activation on the descriptor and surface it: lazy
 *  activation failures would otherwise only be visible in DevTools (the
 *  startup notification covers startup only). */
export function recordActivationFailure(
  descriptor: ExtensionDescriptor, err: unknown,
  notify: (n: { severity: "error"; message: string }) => void,
): void {
  const detail = describeActivationError(err)
  descriptor.activationError = detail
  console.error(`KaminIDE: failed to activate ${descriptor.id}:`, err)
  notify({ severity: "error", message: `Extension ${descriptor.id} failed to activate: ${detail.split("\n")[0]}` })
}

/** Read through a call so flow analysis does not assume the flag is unchanged
 *  across an `await`: an unload can retire a load while it activates. */
export function isRetired(load: { retired?: boolean }): boolean {
  return load.retired === true
}

export function disposeQuietly(id: string, items: readonly Disposable[]): void {
  for (const item of items) {
    try { item.dispose() } catch (err) { console.warn(`KaminIDE: dispose threw for ${id}:`, err) }
  }
}

/** Resolves when `work` settles or after `ms`, whichever is first; never rejects. */
export function settleWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<boolean>((resolve) => { timer = setTimeout(() => { resolve(false) }, ms) })
  const done = work.then(() => true, () => true)
  return Promise.race([done, deadline]).finally(() => { clearTimeout(timer) })
}

/** Call `deactivate()` and wait for its promise up to `ms`. */
export async function deactivateWithin(id: string, module: ExtModule, ms: number): Promise<void> {
  let result: unknown
  try { result = module.deactivate?.() } catch (err) {
    console.warn(`KaminIDE: deactivate threw for ${id}:`, err)
    return
  }
  if (!(result instanceof Promise)) return
  const failed = result.catch((err: unknown) => { console.warn(`KaminIDE: deactivate failed for ${id}:`, err) })
  if (!await settleWithin(failed, ms)) console.warn(`KaminIDE: deactivate of ${id} exceeded ${String(ms)}ms — continuing`)
}

/** Start all hooks together. The child sets one deadline around the whole
 * group, including hooks already running for an extension being disabled. */
export async function deactivateForExit(
  entries: Iterable<{ retired?: boolean; module?: ExtModule; deactivated?: boolean; subscriptions: { dispose(): unknown }[] }>,
  running: Iterable<Promise<void>>,
): Promise<void> {
  const pending = [...running]
  for (const entry of entries) {
    entry.retired = true
    if (entry.deactivated) continue
    entry.deactivated = true
    const module = entry.module
    pending.push(Promise.resolve().then(async () => {
      try { await module?.deactivate?.() }
      finally {
        const disposed = entry.subscriptions.splice(0).map(async item => { await item.dispose() })
        await Promise.allSettled(disposed)
      }
    }))
  }
  for (const result of await Promise.allSettled(pending)) {
    if (result.status === "rejected") console.warn("Extension shutdown failed", result.reason)
  }
}
