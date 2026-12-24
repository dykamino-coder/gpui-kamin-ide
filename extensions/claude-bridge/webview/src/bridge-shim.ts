// Kamin bridge API over the shared host postMessage transport.
import { inv, snd, sub } from './lib/bridge-transport.js'
import { INVOKE, SEND } from '@kamin/bridge-contracts/page-channels'
import { EVENT } from '@kamin/bridge-contracts/page-events'
import { reconnectNonce } from './signals/connection.js'
import { createTabExplicit, resumeTabExplicit } from './lib/tab-create.js'
import { onUndelivered } from './lib/undelivered.js'
import { askStartState } from './lib/start-state.js'
import type { ConnectionConfig, StartState } from '@kamin/bridge-contracts/types'

type AnyFn = (...args: unknown[]) => unknown
const bridge: Record<string, AnyFn> = {}

for (const [name, channel] of Object.entries(INVOKE)) bridge[name] = (...args) => inv(channel, ...args)
for (const [name, channel] of Object.entries(SEND)) bridge[name] = (...args) => snd(channel, ...args)
for (const [name, channel] of Object.entries(EVENT)) {
  bridge[name] = (cb) => sub(channel, cb as (...a: unknown[]) => void)
}

// ─── Specials (arg reshape / dynamic channel / sync return) ──────────────────

// saveTextAs(text, defaultName) — preload wraps both into one object arg.
bridge.saveTextAs = (text, defaultName) => inv('save-text-as', { text, defaultName })
// hooksGetLog(limit?) — preload defaults the limit to 200.
bridge.hooksGetLog = (limit) => inv('hooks:get-log', (limit as number) ?? 200)
// FilePanel PTY — preload packs args into a single object payload.
bridge.ptyWrite = (ptyId, data) => snd('pty:write', { ptyId, data })
bridge.ptyResize = (ptyId, cols, rows) => snd('pty:resize', { ptyId, cols, rows })
bridge.ptyKill = (ptyId) => snd('pty:kill', { ptyId })
// createTab(config) — caller-minted id; a failed create is undone (lib/tab-create.ts).
bridge.createTab = (config) => createTabExplicit(inv, snd, config as ConnectionConfig)
bridge.resumeSession = (config) => resumeTabExplicit(inv, snd, config as ConnectionConfig & { conversationId: string })
// External-MCP elicitation reply uses a per-request dynamic channel.
bridge.respondMcpElicitation = (requestId, payload) => snd(`mcp-elicitation-response:${requestId as string}`, payload)
// Retained legacy generic invoke; the host enforces its registered channel set.
bridge.invoke = (channel, ...args) => inv(String(channel), ...args)

// The first request of the page: what its first screen needs (lib/start-state.ts).
askStartState(() => inv(INVOKE.getStartState) as Promise<StartState>)

// getVersion() is synchronous in preload (sendSync). Prefetch once and serve
// from cache; the version string is only shown in the About/header.
let cachedVersion = ''
void inv('get-version')
  .then((v) => {
    cachedVersion = typeof v === 'string' ? v : ''
  })
  .catch(() => {})
bridge.getVersion = () => cachedVersion

;(window as unknown as { kaminBridge: unknown }).kaminBridge = bridge

// Reconnect recovery. When the extension's WS to the server drops and reconnects
// mid-session, the component-level event subs (registered by useBridgeListeners
// in a useEffect) could end up stale — postMessages keep arriving but streaming +
// JSONL stop being applied (root cause in fix_webview_subs_drop_on_reconnect).
// The OLD fix was a full `location.reload()`, which killed the whole iframe (JS
// state + jsonlEntriesByTab wiped, 2 MB bundle re-parsed, scroll lost) on EVERY
// reconnect. Instead, bump a module-level signal: useBridgeListeners depends on it
// and cleanly re-subscribes (its effect cleanup removes every old handler first,
// so no double-registration) and re-pulls missed entries via a replay — all
// without reloading the iframe. Registered at MODULE load so it survives the wedge.
sub('transport:undelivered', (channel, args) => {
  onUndelivered(String(channel), Array.isArray(args) ? args : [])
})
sub('bridge:reconnected', () => {
  reconnectNonce.value++
})
