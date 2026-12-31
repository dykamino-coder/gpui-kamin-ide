// The open chats of a host as an embedder reaches them (the browser workspace
// runtime, an IDE adapter): each chat's session is a library SessionTab, the
// hooks are the library's TabHooks. The host that owns the registry
// (KaminIDE's TabManager) keeps their order and views; an embedder lists,
// switches, gates and creates chats through this interface alone.
import type { ConnectionConfig } from '../session/tab-types.js'
import type { SessionTab } from './session-tab.js'
import type { TabSocket } from './session-tab-ports.js'
import type { TabHooks } from './tab-hooks.js'

/** A chat's connection settings; an unknown folder is an absent or undefined cwd. */
export type TabConfig = Omit<ConnectionConfig, 'cwd'> & { cwd?: string | undefined }

/** How a chat is created. Trusted host metadata, never taken from a view. */
export interface TabCreation {
  background?: boolean
  workspacePermission?: unknown
  permissionSelection?: unknown
  /** An explicit disconnect survives replacement of the host. */
  restored?: {
    id: string
    label: string
    createdAt: string
    effort?: string | undefined
    manuallyDisconnected?: boolean
  }
  /** The restored chat's record on this host (its unsent messages are filed there). */
  chatKey?: string | undefined
  /** Caller-minted tab id: a lost or late reply can never target another tab. */
  id?: string
  /** Shows its local history but attaches no CLI until the user acts in it. */
  dormant?: boolean
  /** A stored chat opened to be read: its engine starts at the first act in it. */
  toRead?: boolean
}

export interface SessionTabs<Info extends { id: string } = { id: string }, S extends TabSocket = TabSocket> {
  readonly hooks: TabHooks<SessionTab<S>>
  listTabs(): Info[]
  getActiveTabId(): string | null
  switchTab(tabId: string): void
  /** The session of an open chat (a dormant one too); undefined: no such tab. */
  getConnection(tabId: string): SessionTab<S> | undefined
  /** A new chat; its tab id. */
  createTab(config: TabConfig, opts?: TabCreation): string
  /** A chat that resumes `conversationId`; its tab id. */
  resumeSession(config: TabConfig & { conversationId: string; sessionLabel?: string | undefined }, opts?: TabCreation): string
}
