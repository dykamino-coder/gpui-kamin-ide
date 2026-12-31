// Invalidate every project snapshot and cached page owned by an extension,
// including contributed views whose provider has never been registered.
import { randomUUID } from "node:crypto"
import type { EarlyViewMessages } from "./webview-early.js"
import { ViewOwnerKey } from "./webview-key.js"
import type { WebviewStateCache } from "./webview-state-cache.js"
import type { PanelControls, PersistedPanel, ViewRegistration, WebviewViewProvider } from "./webview-types.js"
import type { WebviewWorkspace } from "./webview-workspace.js"

interface MessageOwner {
  workspace: WebviewWorkspace
  active: Map<string, string>
  views: Map<string, ViewRegistration>
  panels: Map<string, PanelControls>
  early: EarlyViewMessages
}

/** The cancellation token a provider's resolve gets: cancelled when the view
 *  it is resolving ends (closed, provider disposed, extension disabled). */
function cancellation() {
  const listeners = new Set<() => void>()
  const token = {
    isCancellationRequested: false,
    onCancellationRequested: (fn: () => void) => {
      listeners.add(fn)
      return { dispose: () => { listeners.delete(fn) } }
    },
  }
  const cancel = (): void => {
    if (token.isCancellationRequested) return
    token.isCancellationRequested = true
    for (const fn of [...listeners]) {
      try { fn() } catch (error) { console.warn("[webview] cancellation listener failed", error) }
    }
    listeners.clear()
  }
  return { token, cancel }
}

/** A failed resolve releases only this attempt, leaving registration retryable.
 *  Returns the cancel of the attempt's token, for the view's end. */
export function resolveMountedProvider(provider: WebviewViewProvider, view: unknown, state: unknown, rollback: () => void): () => void {
  const { token, cancel } = cancellation()
  try {
    void Promise.resolve(provider.resolveWebviewView(view, { state }, token))
      .catch((error: unknown) => { rollback(); console.warn("[webview] provider resolve failed", error) })
  } catch (error) {
    rollback()
    throw error
  }
  return cancel
}

/** Provider replacement preserves the renderer's mounted lifetime. */
export function registerMountedProvider(route: MessageOwner, owners: Map<string, { extensionId: string; providerPath: string | undefined }>, mounted: Map<string, boolean>, resolve: (id: string) => void, viewId: string, provider: WebviewViewProvider, extensionRoot: string | undefined, extensionId: string, retained: boolean): { dispose: () => void } {
  const registration = { provider, extensionRoot, extensionId, retained, generation: randomUUID() }
  owners.set(viewId, { extensionId, providerPath: extensionRoot })
  if (route.views.has(viewId)) disposeOwnedMessage(route, viewId)
  route.views.set(viewId, registration)
  if (mounted.has(viewId)) {
    try { resolve(viewId) }
    catch (error) { console.warn("[webview] mounted provider resolve failed; registration retained for retry", error) }
  }
  return { dispose: () => {
    if (route.views.get(viewId) !== registration) return
    disposeOwnedMessage(route, viewId)
    route.views.delete(viewId)
  } }
}

export function deliverOwnedMessage(route: MessageOwner, id: string, msg: unknown, owner?: string): boolean {
  const editor = route.panels.get(id)
  if (editor?.owner !== undefined) {
    if (owner !== editor.owner) return false
    editor.receiveMessage(msg)
    return true
  }
  const registration = route.views.get(id)
  let key = route.active.get(id) ?? (registration ? route.workspace.key(registration.extensionRoot, id, registration.extensionId) : id)
  if (!registration && owner !== undefined) {
    const pending = ViewOwnerKey.parse(owner)
    if (pending?.viewId !== id || pending.projectRoot !== route.workspace.projectOf(id) || !route.workspace.active()) return false
    key = owner
  }
  if (owner !== undefined && owner !== key) return false
  const target = route.panels.get(key)
  if (target) { target.receiveMessage(msg); return true }
  return route.early.keep(key, msg)
}

export function disposeOwnedMessage(route: MessageOwner, id: string): void {
  const key = ViewOwnerKey.parse(id) ? id : (route.active.get(id) ?? id)
  route.early.take(key)
  route.panels.get(key)?.fireDispose()
}

export function disposeMountedMessage(route: MessageOwner, mounted: Map<string, boolean>, id: string): void {
  const owner = ViewOwnerKey.parse(id)
  const active = owner && route.active.get(owner.viewId)
  if (!owner || active === id || (!active && owner.projectRoot === route.workspace.projectOf(owner.viewId))) mounted.delete(owner?.viewId ?? id)
  disposeOwnedMessage(route, id)
}

interface SnapshotOwner {
  workspace: WebviewWorkspace
  panels: Map<string, PersistedPanel>
  providers: Map<string, string>
  views: Map<string, ViewRegistration>
  states: Map<string, unknown>
  persist: () => void
}

/** An ACK means this project and owner actually accepted the snapshot. */
export function acceptSnapshot(owner: SnapshotOwner, id: string, state: unknown, provider: string | undefined, hasState: boolean, project: string | null | undefined, key?: string): boolean {
  const { workspace, panels, providers, views, states, persist } = owner
  if (!workspace.active() || (project !== undefined && project !== workspace.projectOf(id))) return false
  if (!hasState) state = undefined
  const meta = panels.get(id)
  if (!meta) {
    const registration = views.get(id)
    if (!registration || (provider !== undefined && provider !== (registration.extensionRoot ?? "anonymous"))) return false
    const expected = workspace.key(registration.extensionRoot, id, registration.extensionId)
    if (key !== undefined && key !== expected) return false
    states.set(expected, state)
    return true
  }
  if (provider !== undefined && provider !== providers.get(id)) return false
  meta.state = state
  persist()
  return true
}

export function forgetExtensionViews(
  extensionId: string,
  owner: string | undefined,
  contributed: string[],
  owners: Map<string, { extensionId: string; providerPath: string | undefined }>,
  states: WebviewStateCache,
  dispose: (id: string) => void,
  forget: (id: string) => void,
  panels: Map<string, PanelControls>,
  panelOwners: Map<string, string>,
): void {
  for (const [id, extension] of [...panelOwners]) {
    if (extension === extensionId) panels.get(id)?.hostDispose?.()
  }
  if (owner === undefined) return
  const ids = new Set([...contributed, ...[...owners].filter(([, entry]) => entry.providerPath === owner && entry.extensionId === extensionId).map(([id]) => id)])
  for (const id of ids) {
    if (owners.get(id)?.providerPath === owner && owners.get(id)?.extensionId === extensionId) {
      dispose(id)
      owners.delete(id)
    }
    states.forgetOwner(extensionId, owner, id)
    forget(id)
  }
}

/** A page's queued frames, in order, in one call. A frame whose delivery threw
 *  ends the answer: it and the rest stay unanswered (sent again). */
export function deliverInOrder(msgs: readonly unknown[], deliver: (msg: unknown) => boolean): boolean[] {
  const answers: boolean[] = []
  for (const msg of msgs) {
    try { answers.push(deliver(msg)) } catch (error) {
      console.error("[webview] delivery of a queued frame failed", error)
      break
    }
  }
  return answers
}
