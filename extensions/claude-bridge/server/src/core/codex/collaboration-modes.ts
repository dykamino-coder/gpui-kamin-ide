import type { CodexHost } from './codex-host'

import { isCollaborationMode, type CollaborationMode } from '@kamin/bridge-contracts/collaboration'
export { isCollaborationMode, type CollaborationMode }

const catalogs = new WeakMap<CodexHost, Promise<CollaborationMode[]>>()

/** One preset list per running app-server. A failed probe leaves ordinary turns available. */
export function collaborationModes(host: CodexHost): Promise<CollaborationMode[]> {
  const cached = catalogs.get(host)
  if (cached) return cached
  const catalog = host.rpc
    .request<{ data: Array<{ mode?: unknown }> }>('collaborationMode/list', {}, { timeoutMs: 2000 })
    .then(({ data }) => [...new Set(data.map((entry) => entry.mode).filter(isCollaborationMode))])
    .catch(() => {
      catalogs.delete(host)
      return []
    })
  catalogs.set(host, catalog)
  return catalog
}
