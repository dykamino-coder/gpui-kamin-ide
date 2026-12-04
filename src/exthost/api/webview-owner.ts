// Invalidate every project snapshot and cached page owned by an extension,
// including contributed views whose provider has never been registered.
import type { EarlyViewMessages } from "./webview-early.js"
import { ViewOwnerKey } from "./webview-key.js"
import type { PanelControls, PersistedPanel, ViewRegistration } from "./webview-types.js"
import type { WebviewWorkspace } from "./webview-workspace.js"

interface MessageOwner {
  workspace: WebviewWorkspace
  active: Map<string, string>
  views: Map<string, ViewRegistration>
  panels: Map<string, PanelControls>
  early: EarlyViewMessages
}

export function deliverOwnedMessage(route: MessageOwner, id: string, msg: unknown, owner?: string): void {
  const registration = route.views.get(id)
  let key = route.active.get(id) ?? (registration ? route.workspace.key(registration.extensionRoot, id, registration.extensionId) : id)
  if (!registration && owner !== undefined) {
    const pending = ViewOwnerKey.parse(owner)
    if (pending?.viewId !== id || pending.projectRoot !== route.workspace.project() || !route.workspace.active()) return
    key = owner
  }
  if (owner !== undefined && owner !== key) return
  const target = route.panels.get(key)
  if (target) target.receiveMessage(msg)
  else route.early.keep(key, msg)
}

export function disposeOwnedMessage(route: MessageOwner, id: string): void {
  const key = ViewOwnerKey.parse(id) ? id : (route.active.get(id) ?? id)
  route.early.take(key)
  route.panels.get(key)?.fireDispose()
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
  if (!workspace.active() || (project !== undefined && project !== workspace.project())) return false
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
  states: Map<string, unknown>,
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
    for (const key of states.keys()) {
      const parsed = ViewOwnerKey.parse(key)
      if (parsed?.extensionId === extensionId && parsed.providerPath === owner && parsed.viewId === id) states.delete(key)
    }
    forget(id)
  }
}
