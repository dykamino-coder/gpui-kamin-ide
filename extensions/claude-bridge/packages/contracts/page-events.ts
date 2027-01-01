// Host -> page events of the KaminIDE IPC channel: the channel of each `on...`
// method of KaminBridgeApi. The arguments of every event are the parameters of
// the page's listener of it, and the host sends events only through
// emitPageEvent and the senders below, so a channel the page does not listen
// on, or arguments its listener does not take, do not compile.
import type { ChannelMap } from './page-channels.js'
import type { KaminBridgeApi } from './types.js'
import type { WireRefusal } from './wire-versions.js'

export const EVENT = {
  onCommandsSnapshot: 'commands:snapshot',
  onCommandOutput: 'commands:output',
  onTabCreated: 'tab:created',
  onTabClosed: 'tab:closed',
  onTabSwitched: 'tab:switched',
  onTabListChanged: 'tab:list-changed',
  onOnePage: 'page:one',
  onLogEntry: 'logs:entry',
  onLogsCleared: 'logs:cleared',
  onConnectionStateChange: 'connection-state-changed',
  onOutput: 'pty-output',
  onOutputMissed: 'pty-missed',
  onExit: 'pty-exit',
  onPermissionRequest: 'permission-request',
  onPermissionResolved: 'permission-resolved',
  onMcpActivity: 'mcp-activity',
  onMessageDisplay: 'jsonl-display',
  onJsonlEntries: 'jsonl-entries',
  onOlderPage: 'jsonl:older-page',
  onBoundaries: 'jsonl:boundaries-result',
  onSegmentPage: 'jsonl:segment-page',
  onJsonlStatus: 'jsonl-status',
  onRowsMissed: 'jsonl-missed',
  onJsonlDownloadProgress: 'jsonl:download-progress',
  onJsonlDownloadAllProgress: 'jsonl:download-all-progress',
  onJsonlSubagentEntries: 'jsonl-subagent-entries',
  onStreamingEntry: 'streaming-entry',
  onStreamingDelta: 'streaming-delta',
  onStreamingStatus: 'streaming-status',
  onToastRoute: 'toast:route',
  onToolUsageOpen: 'toolusage-open',
  onCwdChanged: 'cwd-changed',
  onConfigReady: 'config-ready',
  onElicitationRequest: 'elicitation-request',
  onAskUserQuestion: 'ask-user-question',
  onAskUserResolved: 'ask-user-resolved',
  onElicitationResolved: 'elicitation-resolved',
  onQuestionUndelivered: 'question-undelivered',
  onQuestionsStanding: 'questions:standing',
  // The open folder changed under a window-scoped page (it was kept, not reloaded).
  onWorkspaceFolderChanged: 'workspace:folder-changed',
  onAgentSpawned: 'agent-spawned',
  onMcpLoading: 'mcp:loading',
  onMcpReady: 'mcp:ready',
  onSessionTitle: 'session:title',
  onSessionUsage: 'session:usage',
  onSessionCost: 'session:cost',
  onSessionRestarted: 'session-restarted',
  onEngineSwitchProgress: 'engine-switch-progress',
  onAgentPreferences: 'agent-preferences',
  onCodexModels: 'codex-models',
  onEngineModels: 'engine-models',
  onCodexAuth: 'codex-auth',
  onConsoleReset: 'bridge:console-reset',
  onMcpTestLog: 'mcp:test-log',
  onMcpTestLogCleared: 'mcp:test-log-cleared',
  onMcpElicitationResolved: 'mcp-elicitation-resolved',
  onMcpElicitation: 'mcp-elicitation-request',
  onMcpProgress: 'mcp-progress',
  onMcpServersChanged: 'mcp-servers-changed',
  onSavedSessionsChanged: 'saved-sessions:changed',
  onPluginHooksAwaitingApproval: 'plugin-hooks:awaiting-approval',
  onPluginHooksReviewed: 'plugin-hooks:reviewed',
  onPluginCompatibilityChanged: 'plugins:compatibility-changed',
  onPluginsBrowseProgress: 'plugins:browse-progress',
  onSourceProgress: 'sources:progress',
  onExtensionsChanged: 'extensions:changed',
  onExtensionProgress: 'extensions:progress',
  onMarketplaceUpdated: 'marketplaces:updated',
  onMonitorError: 'monitor:error',
  onMonitorOutput: 'monitor:output',
  onMonitorStarted: 'monitor:started',
  onMonitorStopped: 'monitor:stopped',
  onMonitorStatus: 'monitor:status',
  onSessionActivity: 'session:activity',
  onSessionStop: 'session:stop',
  onPtyData: 'pty:data',
  onPtyExit: 'pty:exit',
  onFileViewerExternalChange: 'file-viewer:external-change',
  onFileTreeChange: 'file-tree:change',
  onSubmission: 'session:submission',
  // KaminIDE host Monaco editor's active file + selection (for the composer's
  // "attach file" toggle). Pushed by the extension's editor-context observer.
  onEditorSelection: 'editor-selection',
} as const satisfies ChannelMap

type EventMethod = keyof typeof EVENT
/** Events the page's bridge itself listens to, with no API method. */
interface BridgeEvents {
  /** One chat's upstream socket returned. A workspace transport reconnect has no tab. */
  'bridge:reconnected': [tabId?: string]
  'bridge:console-check': []
  /** The workspace wire both sides speak, answering the page's first frame. */
  'workspace:wire': [version: number]
  /** The answer to workspace:ping. */
  'workspace:pong': []
  /** The host cannot read the page's workspace wire; it closes the socket after this. */
  'workspace:wire-refused': [refusal: WireRefusal]
}
/** A host -> page event channel. */
export type PageEventChannel = (typeof EVENT)[EventMethod] | keyof BridgeEvents
type ListenerArgs<M> = M extends keyof KaminBridgeApi
  ? NonNullable<KaminBridgeApi[M]> extends (listener: (...args: infer A) => unknown, ...rest: never[]) => unknown
    ? A
    : never
  : never
/** The arguments of one event, as the page's listener of it declares them. */
export type PageEventArgs<C extends PageEventChannel> = Extract<
  C extends keyof BridgeEvents
    ? BridgeEvents[C]
    : { [M in EventMethod]: (typeof EVENT)[M] extends C ? ListenerArgs<M> : never }[EventMethod],
  unknown[]
>
/** The arguments after the tab id of an event about one tab. */
export type TabEventArgs<C extends PageEventChannel> = PageEventArgs<C> extends [string, ...infer R] ? R : never

/** The part of a page (a webContents, an IPC sender) that takes events. */
export interface PageEventTarget {
  send(channel: string, ...args: unknown[]): void
}
/** Sends declared events somewhere: one page, every view, a view catching up. */
export type PageEventSender = <C extends PageEventChannel>(channel: C, ...args: PageEventArgs<C>) => void
/** Sends one tab's events; the publisher puts the tab id first. */
export type TabEventPublisher = <C extends PageEventChannel>(channel: C, ...args: TabEventArgs<C>) => void

/** The one sender of host -> page events: a declared channel with the arguments its listener takes. */
export function emitPageEvent<C extends PageEventChannel>(target: PageEventTarget, channel: C, ...args: PageEventArgs<C>): void {
  target.send(channel, ...args)
}

/** One host -> page event as a frame: what the workspace socket carries and a
 *  view's queue holds. A declared channel with the arguments its listener takes. */
export type PageEventFrame<C extends PageEventChannel = PageEventChannel> = { kind: 'event'; channel: C; args: PageEventArgs<C> }

/** The one builder of an event frame. */
export function pageEventFrame<C extends PageEventChannel>(channel: C, ...args: PageEventArgs<C>): PageEventFrame<C> {
  return { kind: 'event', channel, args }
}

/** emitPageEvent to `target`, as a sender. */
export function pageEventSender(target: PageEventTarget): PageEventSender {
  return (channel, ...args) => target.send(channel, ...args)
}

/** The events of `tabId` to `target`. */
export function tabEventPublisher(target: PageEventTarget, tabId: string): TabEventPublisher {
  return (channel, ...args) => target.send(channel, tabId, ...args)
}
