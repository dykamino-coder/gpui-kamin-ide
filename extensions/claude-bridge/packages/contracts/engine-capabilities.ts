// ============================================================================
// What each engine can do, declared by the engine, read by everyone else.
//
// Code outside an engine's driver asks a capability (`capabilitiesOf(engine)
// .transcript === 'native'`), never the engine's name: a new engine is then one
// more table here, and the compiler reports one it lacks. A fact is a value, or
// `false` (checked: it does not), or 'unverified' (nobody has checked). A
// caller that acts only on a proven fact tests `=== true`, so 'unverified' is
// never read as yes, and never silently as a checked no.
// The guard core/engine/engine-name-branches.test.ts keeps name branches out.
// Shared by the server, its UI and the extension: no imports beyond shared/.
// ============================================================================

import type { DashboardEngineId } from './dashboard-engines.js'

export type Fact = boolean | 'unverified'

export interface EngineNetworkFacts {
  /** The CLI's TLS client: Node's bundled roots plus NODE_EXTRA_CA_CERTS, honouring
   *  NODE_TLS_REJECT_UNAUTHORIZED; or the platform store plus its own CA variable. */
  readonly trust: 'node' | 'native'
  /** Variables the CLI reads an extra CA file from, in its order. With native
   *  trust the first is filled from NODE_EXTRA_CA_CERTS when unset. */
  readonly caEnv: readonly string[]
  /** Proxy variables the CLI reads, in its order of precedence. */
  readonly proxyEnv: readonly string[]
  /** Loopback is added to NO_PROXY whenever any proxy variable is set. */
  readonly loopbackNoProxy: boolean
  /** Whether Bridge's intercepting streaming proxy can stand in front of the CLI.
   *  true: a per-session Bridge proxy (Claude); 'shared': the one Bridge engine
   *  proxy when it runs; false: the engine reaches the upstream proxy itself. */
  readonly interception: boolean | 'shared'
}

/** When a chat that is open takes a changed extension. */
export type ExtensionPickup = 'at-once' | 'after-turn' | 'next-start' | 'unverified'

export interface EngineCapabilities {
  /** Extra client tool routes exposed by the session gateway. */
  readonly gatewayExtras: readonly ('skills' | 'plan')[]
  /** Where the transcript records billable usage: on the assistant lines of one
   *  API response, or on separate `system/api_usage` lines (engine-accounting.ts). */
  readonly usageLines: 'assistant' | 'api-usage'
  /** The engine states a conversation's cost itself, and that figure already
   *  holds its subagents' usage. Unless false, that usage is not added again. */
  readonly agentsInOwnCost: Fact
  /** The chat transcript is the CLI's own file, or Bridge's projection of it. */
  readonly transcript: 'native' | 'projection'
  /** A newer transcript in the same directory can be this one's continuation. */
  readonly transcriptSuccessors: Fact
  /** Where an in-place model switch of a single-engine chat is kept: a sidecar
   *  next to the native transcript, or the transcript itself. */
  readonly switchMarkers: 'sidecar' | 'transcript'
  /** The flag Bridge sets on the hook registrations it makes for this engine;
   *  null: the engine runs hooks natively. */
  readonly hookMark: 'codexToolHook' | 'antigravityHook' | null
  /** The CLI rejects a bare `/rename`, so Bridge supplies the title. */
  readonly bareRenameRejected: Fact
  /** The transcript records each plan decision and each permission mode the CLI
   *  runs in, wherever the person answered (chat card or the CLI's own dialog). */
  readonly planDecisionsInTranscript: Fact
  /** An older Bridge stored its automatic 'ask' permission without an origin. */
  readonly autoAskStoredWithoutOrigin: boolean
  /** Match an optimistic send to a transcript echo before the CLI supplies its UUID. */
  readonly reconcileEarlyEcho: boolean
  /** Recheck the input panel before submitting text to a terminal picker. */
  readonly guardPickerFocus: boolean
  /** Permission modes the running CLI switches into in place (no restart, the
   *  turn, queue and history untouched). `always`: from any mode; `bypassLaunch`:
   *  only when its launch made Bypass available. Every other pick restarts the
   *  engine on its conversation; false: every pick restarts it. */
  readonly modeSwitchInPlace: { readonly always: readonly string[]; readonly bypassLaunch: readonly string[] } | false
  /** How the person's rule files (`rules/*.md`) reach the model: from the files
   *  Bridge puts into the session's folder, or as text in the chat's
   *  instructions and in the results of the tools that touch a rule's files. */
  readonly ruleFiles: 'session-files' | 'instructions'
  /** Who brings a rule that is only for certain files (`paths`). The file tools of
   *  a chat are Bridge's, so no CLI sees which file was touched: the text goes with
   *  the tool's result, or through a hook of the engine's own. */
  readonly fileRules: 'tool-result' | 'engine-hook'
  /** When an open chat takes a change of the person's extensions. The tools of
   *  connectors come from the host, so every engine has them at once. */
  readonly extensionPickup: Readonly<Record<'plugin' | 'skill' | 'command' | 'agent' | 'hook', ExtensionPickup>>
  readonly network: EngineNetworkFacts
}

const CLAUDE: EngineCapabilities = {
  gatewayExtras: [],
  usageLines: 'assistant',
  agentsInOwnCost: false,
  transcript: 'native',
  transcriptSuccessors: true,
  switchMarkers: 'sidecar',
  hookMark: null,
  bareRenameRejected: false,
  planDecisionsInTranscript: true,
  autoAskStoredWithoutOrigin: false,
  reconcileEarlyEcho: false,
  guardPickerFocus: false,
  // Claude Code 2.1.336 (claude-mode-switch.ts): Shift+Tab cycles Manual →
  // Accept edits → Plan → Bypass (launched with --dangerously-skip-permissions
  // or --allow-dangerously-skip-permissions) → Auto (when the account has it)
  // → Manual; Don't Ask only leaves to Manual, so it is entered by a launch.
  // set_permission_mode is a control request of `claude -p` only.
  modeSwitchInPlace: { always: ['default', 'acceptEdits', 'plan'], bypassLaunch: ['bypassPermissions'] },
  ruleFiles: 'session-files',
  fileRules: 'tool-result',
  // `/reload-skills` after the turn (claude-driver.ts); plugins are arguments of its launch,
  // their hooks are in a file it watches (claude-client-hooks.ts).
  extensionPickup: { plugin: 'after-turn', skill: 'after-turn', command: 'after-turn', agent: 'after-turn', hook: 'at-once' },
  network: {
    trust: 'node',
    caEnv: ['NODE_EXTRA_CA_CERTS'],
    proxyEnv: ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY'],
    loopbackNoProxy: false,
    interception: true,
  },
}

const CODEX: EngineCapabilities = {
  gatewayExtras: ['skills'],
  usageLines: 'api-usage',
  agentsInOwnCost: false,
  transcript: 'projection',
  transcriptSuccessors: 'unverified',
  switchMarkers: 'transcript',
  hookMark: 'codexToolHook',
  bareRenameRejected: 'unverified',
  planDecisionsInTranscript: 'unverified',
  autoAskStoredWithoutOrigin: false,
  reconcileEarlyEcho: true,
  guardPickerFocus: false,
  // Its modes (collaboration, workspace permission) are turn settings of the
  // live thread, not this chat mode selector (session-ws.ts).
  modeSwitchInPlace: false,
  ruleFiles: 'instructions',
  fileRules: 'tool-result',
  // Bridge's own catalog serves skills and commands; agents are in the thread's configuration.
  extensionPickup: { plugin: 'at-once', skill: 'at-once', command: 'at-once', agent: 'next-start', hook: 'at-once' },
  network: {
    trust: 'native',
    caEnv: ['CODEX_CA_CERTIFICATE', 'SSL_CERT_FILE'],
    proxyEnv: ['HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy'],
    loopbackNoProxy: true,
    interception: 'shared',
  },
}

const ANTIGRAVITY: EngineCapabilities = {
  gatewayExtras: ['skills', 'plan'],
  usageLines: 'api-usage',
  // The status line names total_usd and subagent_usd, not how they relate.
  agentsInOwnCost: 'unverified',
  transcript: 'projection',
  // agy `/clear` starts an independent chat in the same settings directory.
  transcriptSuccessors: false,
  switchMarkers: 'transcript',
  hookMark: 'antigravityHook',
  // "Please provide a new name for the conversation."
  bareRenameRejected: true,
  planDecisionsInTranscript: 'unverified',
  // PR 1397 wrote Antigravity's automatic 'ask' without recording its origin.
  autoAskStoredWithoutOrigin: true,
  reconcileEarlyEcho: false,
  guardPickerFocus: true,
  // Its launch modes restart agy (permission-modes.ts); its Shift+Tab cycle
  // serves only gateway plan approval so far.
  modeSwitchInPlace: false,
  ruleFiles: 'session-files',
  fileRules: 'engine-hook',
  // The whole configuration is applied at idle (antigravity-driver.ts, applyAtIdle).
  extensionPickup: { plugin: 'after-turn', skill: 'after-turn', command: 'after-turn', agent: 'after-turn', hook: 'after-turn' },
  network: {
    trust: 'native',
    caEnv: ['AGY_CA_CERT'],
    proxyEnv: ['AGY_LLM_GATEWAY_PROXY_URL', 'https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY'],
    loopbackNoProxy: false,
    interception: false,
  },
}

export const ENGINE_CAPABILITIES: Readonly<Record<DashboardEngineId, EngineCapabilities>> = {
  claude: CLAUDE,
  codex: CODEX,
  antigravity: ANTIGRAVITY,
}

/** The capabilities of a stored or received engine id. Absent (old data, written
 *  before engines were recorded) is Claude, as everywhere; a value this server
 *  does not run has none (null), so the caller keeps its own fallback. */
export function capabilitiesOf(engine: unknown): EngineCapabilities | null {
  if (engine === undefined || engine === null) return CLAUDE
  return typeof engine === 'string' && Object.prototype.hasOwnProperty.call(ENGINE_CAPABILITIES, engine)
    ? ENGINE_CAPABILITIES[engine as DashboardEngineId]
    : null
}
