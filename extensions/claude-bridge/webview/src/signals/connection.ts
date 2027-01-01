import { signal } from '@preact/signals'

// Bumped on every mid-session WS reconnect (from bridge-shim's `bridge:reconnected`
// handler). useBridgeListeners depends on it so it cleanly re-subscribes its event
// handlers on reconnect — replacing the old `location.reload()` sledgehammer that
// wiped the whole iframe (JS state + jsonlEntriesByTab) and re-parsed the 2 MB
// bundle. The chat iframe now survives a reconnect; only missed entries are
// re-pulled via a replay.
export const reconnectNonce = signal(0)

/** The host is ready to hear which console this page shows. */
export const consoleCheck = signal(0)

// A native page starts attached. In the browser the workspace socket owns this state.
export const workspaceOnline = signal(true)

/** Whether the MCP servers are still connecting; undefined: the host has not said yet.
 *  Commands wait for the answer, but the composer promises no queue before it. */
export const mcpLoading = signal<boolean | undefined>(undefined)
export const tabPromptReady = signal<Map<string, boolean>>(new Map())
/** Per-tab timestamp of last input send — prevents prompt echo from re-enabling input */
export const lastSendAt = signal<Map<string, number>>(new Map())
