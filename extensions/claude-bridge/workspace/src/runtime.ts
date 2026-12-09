import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionContext, Webview } from 'vscode'
import { BridgeHost } from '../../extension/src/bridge-host'
import { ipcMain } from '../../extension/src/shim/host-compat'
import { ConnectionManager } from '../../extension/src/main/ws/connection-manager'
import { configureEnvironment, withEnvironment, type WorkspaceEnvironment } from './environment.js'
import type { ClientFrame, ClientView, HostAttachment, HostFrame, WorkspaceBackend } from './protocol.js'
import { WORKSPACE_HOST_PLACE, projectDirectory, workspaceSessionInstructions } from './session-context.js'
import { WorkspaceSessionState } from './session-state.js'
import { WorkspaceSubmissionState } from './submission-state.js'
import { isAgentEngine } from '../../extension/src/shared/types.js'
import { entryFrames, ViewOutbox } from './view-outbox.js'

export interface SharedBackendOptions {
  root: string
  storage: string
  serverUrl: string
  token: string
  version: string
  environment: WorkspaceEnvironment
}

let started = false

/** Shared handlers have process-wide registries: exactly one runtime per process. */
export function createSharedBackend(options: SharedBackendOptions): WorkspaceBackend & { dispose(): void } {
  if (started) throw new Error('A shared workspace runtime has already been created in this process')
  if (!options.token) throw new Error('A configured workspace token is required')
  const upstream = new URL(options.serverUrl)
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password ||
      upstream.search || upstream.hash || !['/', '/ws/session', ''].includes(upstream.pathname)) {
    throw new Error('Expected a bridge server origin or /ws/session URL')
  }
  const root = fs.realpathSync(options.root)
  const storage = path.resolve(options.storage)
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 })
  const submissionState = new WorkspaceSubmissionState(storage, root, options.serverUrl, options.token)
  // Validate before starting any shared sessions; corruption must not discard
  // duplicate protection and allow ambiguous delivery to execute again.
  submissionState.load()
  // Shared handlers also use process.cwd() outside a tab context. This process
  // belongs to one workspace, so give those handlers the same local machine.
  process.chdir(root)
  configureEnvironment(root, options.environment)
  started = true
  const host = new BridgeHost({
    globalStorageUri: { fsPath: storage },
    extension: { packageJSON: { version: options.version } },
  } as ExtensionContext, { persistConnectionToken: false,
    sessionInstructions: cwd => workspaceSessionInstructions(cwd || root),
    hostTraits: { place: WORKSPACE_HOST_PLACE, preview: Boolean(options.environment.preview) },
    // The host keeps drafts and the delivery state of messages, as in KaminIDE;
    // here they are filed under this workspace and by tab (tab ids outlive a
    // restart), in storage checked above before any session starts.
    ledgers: { root, submissions: submissionState } })
  // The browser workspace has no active editor. Match the native snapshot
  // contract instead of reporting a missing handler during composer startup.
  ipcMain.handle('get-editor-selection', () => null)
  const config = host.getConfigStore()
  config.set({ ...config.get(), serverUrl: options.serverUrl, token: options.token, cwd: root })
  let disposed = false
  let restoring = true
  const manager = host.getTabManager()
  const sessionState = new WorkspaceSessionState(storage, root, options.serverUrl, options.token)
  function persistSessions(): void {
    if (disposed || restoring) return
    try { sessionState.save(manager.listTabs(), manager.getActiveTabId()) }
    catch (error) { console.warn('Could not persist workspace session state:', error instanceof Error ? error.message : String(error)) }
  }
  // A permission choice, including one a restored chat migrates to, is saved
  // when it is made, as the desktop saves it into its session metadata.
  const priorPermissionHook = ConnectionManager.onWorkspacePermission
  ConnectionManager.onWorkspacePermission = (tabId, mode) => {
    priorPermissionHook?.(tabId, mode)
    persistSessions()
  }
  const attachments = new Set<HostAttachment>()
  // This observer belongs to the process, not to a browser socket: the open
  // set is saved while no browser exists. A tab's draft lives as long as the
  // tab is in the list (the host prunes the rest).
  const observer = {
    postMessage(frame: HostFrame) {
      if (frame.channel === 'tab:list-changed' || frame.channel === 'tab:switched') persistSessions()
      if (frame.channel === 'tab:list-changed' && !restoring) host.getDrafts()?.prune()
      return Promise.resolve(true)
    },
    onDidReceiveMessage() { return { dispose() {} } },
  } as unknown as Webview
  const observation = host.attach(observer)
  host.setWebviewVisible(observer, true)
  const saved = sessionState.load()
  for (const tab of saved.tabs) {
    try {
      const engine = tab.engine
      if (engine !== undefined && !isAgentEngine(engine)) throw new Error('Unavailable session engine')
      const connection = { ...config.get(), cwd: projectDirectory(root, tab.cwd),
        ...(engine ? { engine } : {}),
        ...(tab.model ? { model: tab.model } : {}),
        ...(tab.effort ? { effort: tab.effort } : {}) }
      const creation = { background: true, restored: tab, workspacePermission: tab.workspacePermission,
        permissionSelection: tab.permissionSelection }
      if (tab.conversationId) manager.resumeSession({ ...connection, conversationId: tab.conversationId,
        sessionLabel: tab.sessionTitle }, creation)
      else manager.createTab(connection, creation)
    } catch (error) {
      sessionState.recordSkippedSession(tab.id, error instanceof Error ? error.message : String(error))
    }
  }
  host.restoreDelivery(new Set(manager.listTabs().map(tab => tab.id)))
  const active = saved.active && manager.getTab(saved.active) ? saved.active : manager.listTabs()[0]?.id
  if (active) manager.switchTab(active)
  restoring = false
  // A restored chat whose saved permissions were migrated (an old Antigravity
  // chat's automatic 'ask') is saved now, so the reset and its notice happen
  // once, not at every start.
  const savedSelection = new Map(saved.tabs.map(tab => [tab.id, JSON.stringify(tab.permissionSelection ?? null)]))
  if (manager.listTabs().some(tab => savedSelection.has(tab.id) &&
      savedSelection.get(tab.id) !== JSON.stringify(tab.permissionSelection ?? null))) persistSessions()

  // The shared core exposes desktop server administration helpers with arbitrary
  // HTTP destinations. Keep them closed until the browser's pinned proxy exists.
  const blocked = new Set(['bridge:create-token', 'bridge:server-version', 'bridge:server-fetch'])
  function pinned(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected connection config')
    return { ...value, serverUrl: options.serverUrl, token: options.token,
      cwd: projectDirectory(root, (value as { cwd?: unknown }).cwd) }
  }
  function redact(value: unknown): unknown {
    if (typeof value === 'string') return value.split(options.token).join('[workspace credential]')
    if (Array.isArray(value)) return value.map(redact)
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redact(v)]))
    return value
  }
  function attach(view: ClientView): HostAttachment {
    if (disposed) throw new Error('Workspace runtime is closed')
    let listener: ((frame: ClientFrame) => unknown) | undefined
    let detached = false
    // Paced and ordered: a snapshot is built frame by frame as the socket takes
    // it, so a large or slow view no longer overflows the transport buffer.
    const outbox = new ViewOutbox(frame => detached ? Promise.resolve(false) : view.postMessage(redact(frame) as HostFrame))
    const webview = {
      postMessage: (frame: HostFrame) => outbox.post(frame),
      onDidReceiveMessage(callback: (frame: ClientFrame) => unknown) {
        listener = callback
        return { dispose() { listener = undefined } }
      },
    } as unknown as Webview
    const subscription = host.attach(webview)
    host.setWebviewVisible(webview, true)
    function snapshot(tabId?: string, full = false): void {
      const manager = host.getTabManager()
      const list = manager.tabListSnapshot()
      const tabs = list.tabs
      const active = manager.getActiveTabId()
      const id = tabId || active
      // Capture everything now (no await): later live events queue behind this
      // snapshot and cannot overtake it. Frames are built as the view takes them.
      const state = id ? manager.getConnection(id)?.getViewSnapshot() : undefined
      const presented = full ? host.deliverySnapshot() : []
      const event = (channel: string, ...args: unknown[]): HostFrame => ({ kind: 'event', channel, args })
      outbox.stream((function* () {
        if (full) {
          yield event('workspace:snapshot-start', tabs, active, sessionState.recovery)
          yield event('tab:list-changed', tabs, list.revision)
        }
        if (id) {
          yield event('jsonl-status', id, { status: 'watching', replayComplete: false })
          yield* entryFrames(state?.entries ?? [], slice => event('jsonl-entries', id, slice))
          for (const slot of state?.subagents ?? []) {
            yield* entryFrames(slot.entries, slice => event('jsonl-subagent-entries', id, slot.agentName, slice, slot.agentId))
          }
          if (state?.boundaries) yield event('jsonl:boundaries-result', id, state.boundaries)
          yield event('jsonl-status', id, state?.status ?? { status: 'watching', replayComplete: true, unknownTab: true })
          if (state?.streaming) yield event('streaming-entry', id, state.streaming)
        }
        if (full) {
          yield* presented
          yield event('workspace:snapshot-end')
        }
      })())
    }
    const attachment: HostAttachment = {
      async receive(frame) {
        if (disposed || detached) throw new Error('Workspace view is closed')
        if (frame.kind === 'invoke-diagnostic' || frame.kind === 'invoke-release' || frame.kind === 'invoke-human-wait') { await listener?.(frame); return }
        try {
          if (frame.kind === 'send' && frame.channel === 'workspace:sync') { snapshot(undefined, true); return }
          // A network client names only drafts of the tabs this workspace has.
          if (frame.kind === 'invoke' && (frame.channel === 'workspace:draft:get' || frame.channel === 'workspace:draft:update') &&
              (typeof frame.args[0] !== 'string' || !manager.getTab(frame.args[0]))) throw new Error('Unknown draft session')
          if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') { snapshot(typeof frame.args[0] === 'string' ? frame.args[0] : undefined); return }
          if (blocked.has(frame.channel)) throw new Error(`Browser adapter is pending for ${frame.channel}`)
          if (frame.kind === 'invoke' && !ipcMain.hasHandler(frame.channel)) throw Object.assign(new Error(`Unsupported workspace invoke: ${frame.channel}`), { code: 'UNSUPPORTED_CHANNEL' })
          if (frame.kind === 'send' && ipcMain.listenerCount(frame.channel) === 0) throw new Error(`Unsupported workspace send: ${frame.channel}`)
          const args = [...frame.args]
          if (['set-config', 'connect', 'tab:create', 'session:resume'].includes(frame.channel)) args[0] = pinned(args[0])
          if (frame.channel === 'pty-submit-text' && !host.getTabManager().getConnection(String(args[0]))) throw new Error('Unknown submission session')
          await withEnvironment(options.environment, () => listener?.({ ...frame, args }))
          if (frame.channel === 'disconnect') { host.forgetDeliverySessions(); persistSessions() }
        } catch (error) {
          if (frame.kind !== 'invoke') throw error
          await webview.postMessage({ kind: 'invoke-reply', id: frame.id, generation: frame.generation,
            ok: false, error: error instanceof Error ? error.message : 'Workspace dispatch failed',
            errorCode: (error as { code?: string } | null)?.code })
        }
      },
      dispose() {
        if (detached) return
        detached = true
        outbox.close()
        subscription.dispose()
        attachments.delete(attachment)
      },
    }
    attachments.add(attachment)
    return attachment
  }
  return {
    attach,
    dispose() {
      if (disposed) return
      disposed = true
      ConnectionManager.onWorkspacePermission = priorPermissionHook
      for (const attachment of [...attachments]) attachment.dispose()
      observation.dispose()
      host.dispose()
    },
  }
}
