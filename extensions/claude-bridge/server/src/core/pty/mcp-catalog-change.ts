// One tools/list_changed per real change of what the session's gateway offers.
// A reattaching client can change the host declaration (which built-in tools it
// runs, and the host wording in their descriptions) and the external-tool
// snapshot at once: the engine hears one announcement, counted like any other.
import { sessionToolCatalog, type CatalogSource } from './mcp-session-catalog'
import { notifyToolListChanged, toolCatalogFingerprint } from './mcp-tool-notify'
import { countToolListChanged } from './tool-schema-counters'

/** The identity of everything tools/list would offer now. */
export function catalogFingerprint(session: CatalogSource): string {
  return toolCatalogFingerprint(sessionToolCatalog(session).tools)
}

/** Announces the catalog when it differs from `before` for an engine that already
 *  initialized MCP (before that, its first tools/list reads it anyway). */
export function announceCatalogChange(
  session: CatalogSource & { id: string; mcpInitialized: boolean },
  before: string,
  reason: string,
): boolean {
  if (catalogFingerprint(session) === before) return false
  if (session.mcpInitialized)
    countToolListChanged(session, reason, session.registeredTools.length, notifyToolListChanged(session.id))
  return true
}
