// The open chats of a host as an embedder reaches them (the browser workspace
// runtime, an IDE adapter): each chat's session is a library SessionTab, the
// hooks are the library's TabHooks. Creating tabs, their order and the views
// stay with the host that owns the registry (KaminIDE's TabManager).
import type { SessionTab } from './session-tab.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabHooks } from './tab-hooks.js'

export interface SessionTabs<Info extends { id: string } = { id: string }, S extends TabSocket = TabSocket> {
  readonly hooks: TabHooks<SessionTab<S>>
  listTabs(): Info[]
  getActiveTabId(): string | null
  switchTab(tabId: string): void
  /** The session of an open chat (a dormant one too); undefined: no such tab. */
  getConnection(tabId: string): SessionTab<S> | undefined
}