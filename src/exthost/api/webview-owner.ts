// Invalidate every project snapshot and cached page owned by an extension,
// including contributed views whose provider has never been registered.
import type { PersistedPanel, ViewRegistration } from "./webview-types.js"
import type { WebviewWorkspace } from "./webview-workspace.js"

interface SnapshotOwner {
  workspace: WebviewWorkspace
  panels: Map<string, PersistedPanel>
  providers: Map<string, string>
  views: Map<string, ViewRegistration>
  states: Map<string, unknown>
  persist: () => void
}

/** An ACK means this project and owner actually accepted the snapshot. */
export function acceptSnapshot(owner: SnapshotOwner, id: string, state: unknown, provider: string | undefined, hasState: boolean, project: string | null | undefined): boolean {
  const { workspace, panels, providers, views, states, persist } = owner
  if (!workspace.active() || (project !== undefined && project !== workspace.project())) return false
  if (!hasState) state = undefined
  const meta = panels.get(id)
  if (!meta) {
    const registration = views.get(id)
    if (!registration || (provider !== undefined && provider !== (registration.extensionRoot ?? "anonymous"))) return false
    states.set(workspace.key(registration.extensionRoot, id), state)
    return true
  }
  if (provider !== undefined && provider !== providers.get(id)) return false
  meta.state = state
  persist()
  return true
}

export function forgetExtensionViews(
  owner: string,
  contributed: string[],
  owners: Map<string, string | undefined>,
  states: Map<string, unknown>,
  dispose: (id: string) => void,
  forget: (id: string) => void,
): void {
  const ids = new Set([...contributed, ...[...owners].filter(([, root]) => root === owner).map(([id]) => id)])
  for (const id of ids) {
    if (owners.get(id) === owner) {
      dispose(id)
      owners.delete(id)
    }
    for (const key of states.keys()) {
      const [, provider, view] = JSON.parse(key) as [unknown, unknown, unknown]
      if (provider === owner && view === id) states.delete(key)
    }
    forget(id)
  }
}
