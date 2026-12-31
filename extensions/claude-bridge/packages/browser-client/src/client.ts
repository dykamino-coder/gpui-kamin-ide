// Framework-agnostic client of one workspace host: the same socket and frame
// transport as the bundled browser UI, plus a typed facade over the channels
// an embedding chat UI needs. Raw invoke/send/on remain available for the rest
// (see the channel tables in packages/contracts/page-channels.ts and page-events.ts).
import type { HttpFetch } from '@kamin/bridge-client/http'
import type { SubmissionUpdate } from '@kamin/bridge-submissions'
import { hostAddresses } from './address'
import type { BridgeClient, BridgeClientOptions } from './api'
import { hostConnection } from './connection'
import { sessionStorageIdentity } from './file-view'
import { hooksApi } from './hooks'
import { extensionsApi } from './extensions'
import { sourcesApi } from './sources'
import { mcpApi } from './mcp'
import { monitorsApi } from './monitors'
import { agentsApi, pluginsApi, skillsApi } from './plugins'
import { mintTabId, openTab, TabSwitchOrder } from './tab-open'
import type { Dispose } from './transport'
import type {
  CreatedDirectory,
  ElicitationRequest,
  EngineModelsPayload,
  EngineSwitchProgress,
  JsonlEntry,
  JsonlStatus,
  PermissionRequest,
  PreviewState,
  SavedSession,
  SessionActivity,
  SessionRestarted,
  SessionUsage,
  StreamingDelta,
  Tab,
  TabId,
  UserQuestion,
} from './types'
import { workspaceHttp } from './workspace-http'
import { workspaceSync } from './workspace-sync'

export function createBridgeClient(options: BridgeClientOptions = {}): BridgeClient {
  const origin = new URL(options.origin ?? location.origin).origin
  const addresses = hostAddresses(options.base, origin)
  const socketUrl = addresses.ws('/bridge')
  // The host's HTTP methods, with the page's session cookie; a passed fetch replaces the runtime's.
  const request = options.fetch
  const http = workspaceHttp({
    origin,
    ...(options.base ? { base: options.base } : {}),
    ...(request ? { fetch: ((url, init) => request(url, init as RequestInit)) as HttpFetch } : {}),
  })
  let tabs: Tab[] = []
  let active: TabId | null = null
  let order = new TabSwitchOrder()
  let preview: PreviewState | null = null

  const connection = hostConnection({
    url: socketUrl.href,
    createSocket: options.createSocket,
    fileViewIdentity: options.fileViewIdentity ?? sessionStorageIdentity(socketUrl),
    port: (socket) => snapshots.port(socket),
    answers: http.signedIn,
    lost: () => snapshots.disconnect(),
    over() {
      tabs = []
      order = new TabSwitchOrder()
      active = null
      preview = null
    },
  })
  const { live, on, invoke } = connection
  const snapshots = workspaceSync((syncId) => live().snd('workspace:sync', { syncId }), options.syncTimeoutMs ?? 15_000)

  // Internal state followers; registered once, re-attached with every transport.
  on('workspace:snapshot-start', (list, current) => {
    tabs = Array.isArray(list) ? structuredClone(list as Tab[]) : []
    active = typeof current === 'string' ? current : null
    snapshots.start({ tabs, active })
  })
  on('workspace:snapshot-end', snapshots.end)
  on('tab:list-changed', (list) => {
    if (Array.isArray(list)) tabs = structuredClone(list as Tab[])
  })
  // The host owns the active tab: `null` is its "no tab" (the last one closed).
  on('tab:switched', (id, seq, generation) => {
    if ((typeof id === 'string' || id === null) && order.take(seq, generation)) active = id
  })
  on('workspace:preview-state', (state) => {
    if (state && typeof state === 'object') preview = structuredClone(state as PreviewState)
  })
  on('bridge:reconnected', () => {
    if (options.syncOnReconnect !== false) snapshots.refresh()
  })

  return {
    get connectionState() {
      return connection.state
    },
    onConnectionState: connection.onState,
    connect: connection.connect,
    disconnect: connection.disconnect,
    invoke,
    send(channel, ...args) {
      live().snd(channel, ...args)
    },
    on,

    sync: snapshots.sync,
    tabs: () => structuredClone(tabs),
    activeTabId: () => active,
    async createTab(tabOptions = {}) {
      return openTab(live(), 'tab:create', tabOptions, mintTabId(), 'The workspace did not create a session')
    },
    async resumeSession(conversationId, resumeOptions = {}) {
      const { label, ...rest } = resumeOptions
      return openTab(
        live(),
        'session:resume',
        { ...rest, conversationId, ...(label ? { sessionLabel: label } : {}) },
        mintTabId(),
        'The workspace did not resume the session',
      )
    },
    switchTab(id) {
      // Not applied here: the host may refuse it; its `tab:switched` sets it.
      live().snd('tab:switch', id)
    },
    closeTab(id) {
      live().snd('tab:close', id)
    },
    submitPrompt(tab, text, submissionId, original) {
      const args: unknown[] = [tab, text]
      if (submissionId !== undefined || original !== undefined) args.push(submissionId)
      if (original !== undefined) args.push(original)
      live().snd('pty-submit-text', ...args)
    },
    onSubmission: listener => on('session:submission', (tab, update) => listener(tab as TabId, update as SubmissionUpdate)),
    submissionAction: (...args) => live().snd('submission-action', ...args),
    escapeSession: (...args) => live().snd('session:escape', ...args),
    claimRefusalRestores: (...args) => invoke('submission:claim-restores', ...args),
    resolveKeptRefusal: (...args) => invoke('submission:resolve-kept', ...args),
    submissionDraft: (...args) => invoke('submission:draft', ...args),
    dismissQueued: (...args) => invoke('workspace:queue-dismiss', ...args),
    getWorkspaceDraft: (...args) => invoke('workspace:draft:get', ...args),
    updateWorkspaceDraft: (...args) => invoke('workspace:draft:update', ...args),
    dismissDraftNotice: (...args) => invoke('workspace:draft:dismiss', ...args),
    interrupt(tab) {
      live().snd('session:interrupt', tab)
    },
    onMessageDisplay: (listener) =>
      on('jsonl-display', (tab, id, text) => listener(tab as TabId, id as string, text as string)),
    onJsonlEntries: (listener) =>
      on('jsonl-entries', (tab, entries) =>
        listener(tab as TabId, Array.isArray(entries) ? (entries as JsonlEntry[]) : []),
      ),
    onStreaming: (listener) => on('streaming-entry', (tab, entry) => listener(tab as TabId, entry as JsonlEntry)),
    onStatus: (listener) => on('jsonl-status', (tab, status) => listener(tab as TabId, status as JsonlStatus)),
    onTabsChanged(listener) {
      const notify = () => listener(structuredClone(tabs), active)
      const stops = [on('tab:list-changed', notify), on('tab:switched', notify), on('workspace:snapshot-start', notify)]
      return () => {
        for (const stop of stops) stop()
      }
    },
    onStreamingDelta: (listener) =>
      on('streaming-delta', (tab, delta) => listener(tab as TabId, delta as StreamingDelta)),
    onActivity: (listener) =>
      on('session:activity', (tab, activity) => listener(tab as TabId, activity as SessionActivity)),
    onUsage: (listener) => on('session:usage', (tab, usage) => listener(tab as TabId, usage as SessionUsage)),
    savedSessions: () => invoke<SavedSession[]>('session:get-saved'),

    onPermissionRequest: (listener) =>
      on('permission-request', (tab, request) => listener(tab as TabId, request as PermissionRequest)),
    respondPermission(requestId, decision, tab) {
      live().snd('permission-response', requestId, decision, ...(tab === undefined ? [] : [tab]))
    },
    onQuestion: (listener) =>
      on('ask-user-question', (tab, question) => listener(tab as TabId, question as UserQuestion)),
    answerQuestion(requestId, answer, tab) {
      live().snd('ask-user-response', requestId, answer, ...(tab === undefined ? [] : [tab]))
    },
    onElicitation: (listener) =>
      on('elicitation-request', (tab, request) => listener(tab as TabId, request as ElicitationRequest)),
    respondElicitation(requestId, action, content, tab) {
      live().snd('elicitation-response', requestId, action, ...(tab !== undefined ? [content, tab] : content ? [content] : []))
    },

    requestEngineModels(tab, engine) {
      live().snd('engine:models', tab, engine)
    },
    onEngineModels: (listener) => on('engine-models', (tab, data) => listener(tab as TabId, data as EngineModelsPayload)),
    setModel(tab, model, engine) {
      live().snd('change-model', tab, model, ...(engine === undefined ? [] : [engine]))
    },
    onEngineSwitchProgress: (listener) =>
      on('engine-switch-progress', (tab, data) => listener(tab as TabId, data as EngineSwitchProgress)),
    onSessionRestarted: (listener) =>
      on('session-restarted', (tab, data) => listener(tab as TabId, data as SessionRestarted)),
    setEffort(tab, effort) {
      live().snd('change-effort', tab, effort)
    },
    setToolPermissionMode(tab, mode) {
      live().snd('change-permission-mode', tab, mode)
    },

    saveAttachment: (base64, name) => invoke<string>('save-dropped-file', base64, name),
    saveImage: (base64, mimeType) => invoke<string>('save-clipboard-image', base64, mimeType),

    files: {
      createDirectory: (path) => invoke<CreatedDirectory>('file-tree:create-dir', path),
    },

    selectSubagent(tab, agentId) {
      live().snd('jsonl:subagent-select', tab, agentId)
    },
    onSubagentEntries: (listener) =>
      on('jsonl-subagent-entries', (tab, agentName, entries, agentId) =>
        listener({
          tab: tab as TabId,
          agentName: String(agentName ?? ''),
          entries: Array.isArray(entries) ? entries : [],
          ...(typeof agentId === 'string' ? { agentId } : {}),
        }),
      ),

    monitors: monitorsApi(connection),
    mcp: mcpApi(connection),
    skills: skillsApi(connection),
    agents: agentsApi(connection),
    plugins: pluginsApi(connection),
    hooks: hooksApi(connection),
    sources: sourcesApi(connection),
    extensions: extensionsApi(connection),

    preview: {
      state: () => preview && structuredClone(preview),
      onState(listener) {
        if (preview) listener(structuredClone(preview))
        return on('workspace:preview-state', (state) => listener(state as PreviewState))
      },
      async fetchState() {
        return http.previewState()
      },
      async unmount() {
        await http.unmountPreview()
      },
    },
  }
}
