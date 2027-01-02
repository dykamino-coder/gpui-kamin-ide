import { createWorkspaceRedactor } from '@kamin/bridge-host/workspace-credentials'
import fs from 'node:fs'
import path from 'node:path'
import type { ExtensionContext, Webview } from 'vscode'
import { configureOwnedNotices, configureToastGate, configureTransientNotice } from '@kamin/bridge-host/main/notifications/toast-window'
import { disposeShellTools } from '@kamin/bridge-host/main/mcp/tools/shell-prewarm'
import { BridgeHost } from '@kamin/bridge-host/bridge-host'
import { ipcMain } from '@kamin/bridge-host/shim/host-compat'
import { configureEnvironment, withEnvironment, type WorkspaceEnvironment } from './environment.js'
import type { ClientFrame, ClientView, HostAttachment, HostFrame, WorkspaceBackend } from './protocol.js'
import { WORKSPACE_HOST_PLACE, projectDirectory, workspaceSessionInstructions } from './session-context.js'
import { SkippedProjects, WorkspaceSessionState, type OpenSession } from './session-state.js'
import { publication } from './session-publication.js'
import { WorkspaceSubmissionState } from '@kamin/bridge-host/submission-state'
import { isAgentEngine } from '@kamin/bridge-host/shared/types'
import { catchUp } from '@kamin/bridge-host/catch-up'
import { type SessionTabs, openSessionRecord, sessionRecordOf } from '@kamin/bridge-client/host'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import type { WebSocket } from 'ws'
import { UNSUPPORTED_REQUEST, invokeFailure, readWorkspaceSync } from '@kamin/bridge-contracts/workspace-protocol'
import { isRecord } from '@kamin/bridge-contracts/is-record'
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface SharedBackendOptions {
  openedConfig?: import('@kamin/bridge-host/main/config/store').ConfigStore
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
  const { serverUrl, token } = options
  const redact = createWorkspaceRedactor(token)
  const upstream = new URL(serverUrl)
  if (!['ws:', 'wss:', 'http:', 'https:'].includes(upstream.protocol) || upstream.username || upstream.password ||
      upstream.search || upstream.hash || !['/', '/ws/session', ''].includes(upstream.pathname)) {
    throw new Error('Expected a bridge server origin or /ws/session URL')
  }
  const root = fs.realpathSync(options.root)
  const storage = path.resolve(options.storage)
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 })
  const submissionState = new WorkspaceSubmissionState(storage, root, serverUrl, token)
  // Validate before starting any shared sessions; corruption must not discard
  // duplicate protection and allow ambiguous delivery to execute again.
  submissionState.load()
  // Shared handlers also use process.cwd() outside a tab context. This process
  // belongs to one workspace, so give those handlers the same local machine.
  process.chdir(root)
  configureEnvironment(root, options.environment)
  configureOwnedNotices(options.environment.notices ?? null)
  configureTransientNotice((text, { severity, durationMs }, ...actions) =>
    options.environment.message(severity ?? 'info', text, actions, durationMs))
  started = true
  const host = new BridgeHost({
    globalStorageUri: { fsPath: storage },
    extension: { packageJSON: { version: options.version } },
  } as ExtensionContext, { persistConnectionToken: false, openedConfig: options.openedConfig,
    sessionInstructions: cwd => workspaceSessionInstructions(cwd || root),
    afterOpening: async () => { await latest },
    hostTraits: { place: WORKSPACE_HOST_PLACE, preview: Boolean(options.environment.preview) },
    ledgers: { root, submissions: submissionState } })
  // The browser workspace has no active editor. Match the native snapshot
  // contract instead of reporting a missing handler during composer startup.
  ipcMain.handle('get-editor-selection', () => null)
  const config = host.getConfigStore()
  configureToastGate({ notificationsEnabled: () => config.getNotifications().backgroundToasts })
  config.useStarted({ ...config.get(), serverUrl, token, cwd: root })
  let disposed = false
  let restoring = true
  const sessions: SessionTabs<TabInfo, WebSocket> = host.getTabManager()
  const sessionState = new WorkspaceSessionState(storage, root, serverUrl, token)
  const saved = sessionState.load()
  const skipped = new SkippedProjects()
  /** Chats that did not open. Their drafts are kept until each is in a chat that did. */
  const unopened = new Map<string, { tab: OpenSession; reason: string }>()
  // A close also schedules host pruning independently of the list observer.
  // Until both snapshots commit, protect the last membership and all live tabs.
  host.getDrafts()?.useChats({ key: id => id, live: () => {
    if (!sessionState.canPersist) throw new Error('Unknown saved membership, preserving all drafts')
    return [...sessionState.committed.keys(), ...unopened.keys(), ...sessions.listTabs().map(tab => tab.id)]
  } })
  let warned = false
  async function persistSessions(): Promise<boolean> {
    if (disposed || restoring) return false
    try {
      await sessionState.save(sessions.listTabs(), sessions.getActiveTabId(), async live => {
        if (!await host.flushChatRecords()) throw new Error('Could not save chat records')
        return skipped.reconcile(live, (from, to) => {
          const drafts = host.getDrafts()
          if (!drafts?.refile) throw new Error('Cannot restore draft ownership')
          return drafts.refile(from, to)
        })
      })
      warned = false
      return true
    }
    catch (error) {
      console.warn('Could not persist workspace session state:', errorText(error))
      if (!warned && !disposed) {
        warned = true
        const text = 'Open chats could not be saved. You can keep working, but some chats may not reopen after restart. Check available storage.'
        void options.environment.message('warning', text, []).catch(() => {})
      }
    }
    return false
  }
  const priorPermissionHook = sessions.hooks.onWorkspacePermission
  sessions.hooks.onWorkspacePermission = (tabId, mode) => {
    priorPermissionHook?.(tabId, mode)
    changed()
  }
  const attachments = new Set<HostAttachment>()
  // Subscribe at the source. A view's transport can still be draining an
  // earlier snapshot when the create handler returns its new id.
  let latest: Promise<boolean> | undefined
  const bindings = publication(sessionState, () => latest, () => host.getTabManager().notifyTabListChanged())
  function changed() {
    if (restoring || disposed || bindings.refreshing) return
    latest = persistSessions()
    const writing = latest
    void writing.then(saved => {
      if (!saved || disposed) return
      if (writing === latest) bindings.saved()
      host.getDrafts()?.prune()
    })
  }
  const unsubscribe = host.getTabManager().onDidChangeTabs(changed)
  for (const tab of saved.tabs) {
    try {
      const engine = tab.engine
      if (engine !== undefined && !isAgentEngine(engine)) throw new Error('Unavailable session engine')
      const record = sessionRecordOf({ ...tab, engine }, 'inherit', cwd => {
        try { return projectDirectory(root, cwd) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code && !cwd?.includes('\0')) skipped.remember(tab)
          throw error
        }
      })
      openSessionRecord(sessions, config.get(), record,
        { background: true, restored: tab, toRead: tab.id !== saved.active })
    } catch (error) {
      const reason = errorText(error)
      sessionState.recordSkippedSession(tab.id, reason)
      unopened.set(tab.id, { tab, reason })
    }
  }
  host.restoreDelivery(new Set(sessions.listTabs().map(tab => tab.id)))
  const active = saved.active && sessions.getConnection(saved.active) ? saved.active : sessions.listTabs()[0]?.id
  if (active) sessions.switchTab(active)
  restoring = false
  if (saved.tabs.length) changed()
  /** What did not open is told once it is known where its drafts are. */
  let settled = !unopened.size
  async function keepDrafts(): Promise<void> {
    let kept = false
    for (const [id, { tab, reason }] of unopened) {
      if (disposed) return
      try {
        const chat = await host.recoverDraft(id, tab)
        unopened.delete(id)
        if (!chat) continue
        kept = true
        sessionState.recordKeptDraft(chat, reason)
        // It had nothing but the draft: there is no chat to try again.
        if (!tab.conversationId) skipped.close(id)
        if (id === saved.active && (sessions.getActiveTabId() ?? undefined) === active) sessions.switchTab(chat)
      } catch (error) {
        console.warn('Could not move the draft of a chat that did not open. It stays saved.', errorText(error))
      }
    }
    settled = true
    if (kept) changed()
    host.broadcast('workspace:recovery', sessionState.recovery)
  }
  if (!settled) void keepDrafts()

  // The shared core exposes desktop server administration helpers with arbitrary
  // HTTP destinations. Only withBrowserServer may serve these through its pinned origin.
  const blocked = new Set(['bridge:create-token', 'bridge:server-version', 'bridge:server-fetch'])
  function pinned(value: unknown): Record<string, unknown> {
    if (!isRecord(value)) throw new Error('Expected connection config')
    return { ...value, serverUrl, token,
      cwd: projectDirectory(root, (value as { cwd?: unknown }).cwd, (value as { backgroundDraft?: unknown }).backgroundDraft === true) }
  }
  function attach(view: ClientView): HostAttachment {
    if (disposed) throw new Error('Workspace runtime is closed')
    let listener: ((frame: ClientFrame) => unknown) | undefined
    let detached = false
    const webview = {
      async postMessage(frame: HostFrame) {
        if (detached) return false
        const copy = redact(frame) as HostFrame
        await bindings.publish(copy)
        if (detached) return false
        return view.postMessage(copy)
      },
      onDidReceiveMessage(callback: (frame: ClientFrame) => unknown) {
        listener = callback
        return { dispose() { listener = undefined } }
      },
    } as unknown as Webview
    // The page keeps only the window it shows; its start reply is followed by
    // that window, as its replay requests are (snapshot below).
    // It also shows the customize sections (`shell`).
    const subscription = host.attach(webview, 'chat', { windowed: true, shell: true, packs: false })
    host.setWebviewVisible(webview, true)
    // The page's catch-up, composed by the library as for a KaminIDE view;
    // captured now, so later live events queue behind it in the view's queue.
    // A chat shown after the start comes with its receipts.
    function snapshot(tabId?: string, full = false, syncId?: number): void {
      const id = tabId || sessions.getActiveTabId()
      catchUp(host, [webview], { ...(full ? { bracket: { recovery: settled ? sessionState.recovery : undefined, syncId }, delivery: true } : {}),
        ...(id ? { transcript: { tabId: id, source: 'window' as const } } : {}),
        ...(!full && id ? { receipts: id } : {}) })
    }
    const attachment: HostAttachment = {
      async receive(frame) {
        if (disposed || detached) throw new Error('Workspace view is closed')
        if (frame.kind === 'invoke-diagnostic' || frame.kind === 'invoke-release' || frame.kind === 'invoke-human-wait') { await listener?.(frame); return }
        try {
          if (frame.kind === 'send' && frame.channel === 'workspace:sync') {
            const { syncId, waiting } = readWorkspaceSync(frame.args)
            if (waiting) host.readsPacks(webview, waiting)
            snapshot(undefined, true, syncId)
            return
          }
          if (frame.kind === 'send' && frame.channel === 'workspace:chat-visible') { host.setChatVisible(webview, frame.args[0] !== false); return }
          // A network client names only drafts of the tabs this workspace has.
          if (frame.kind === 'invoke' && frame.channel.startsWith('workspace:draft:') &&
              (typeof frame.args[0] !== 'string' || !sessions.getConnection(frame.args[0]))) throw new Error('Unknown draft session')
          if (frame.kind === 'send' && frame.channel === 'jsonl:request-replay') { snapshot(typeof frame.args[0] === 'string' ? frame.args[0] : undefined); return }
          if (blocked.has(frame.channel)) throw new Error('This is not available in the browser.')
          if (frame.kind === 'invoke' && !ipcMain.hasHandler(frame.channel)) throw Object.assign(new Error(UNSUPPORTED_REQUEST), { code: 'UNSUPPORTED_CHANNEL' })
          if (frame.kind === 'send' && ipcMain.listenerCount(frame.channel) === 0) throw new Error(`Unsupported workspace send: ${frame.channel}`)
          const args = [...frame.args]
          if (frame.kind === 'send' && frame.channel === 'tab:close' && typeof args[0] === 'string' && skipped.close(args[0])) {
            changed()
            return
          }
          if (['set-config', 'connect', 'tab:create', 'session:resume'].includes(frame.channel)) args[0] = pinned(args[0])
          if (frame.channel === 'pty-submit-text' && !sessions.getConnection(String(args[0]))) throw new Error('Unknown submission session')
          await withEnvironment(options.environment, () => listener?.({ ...frame, args }))
        } catch (error) {
          if (frame.kind !== 'invoke') throw error
          console.error(`[bridge] ${frame.channel}: ${errorText(error)}`)
          await host.sendTo(webview, invokeFailure(frame, error, 'Workspace dispatch failed',
            (error as { code?: string } | null)?.code)).catch(() => false)
        }
      },
      dispose() {
        if (detached) return
        detached = true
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
      sessions.hooks.onWorkspacePermission = priorPermissionHook
      for (const attachment of [...attachments]) attachment.dispose()
      unsubscribe()
      configureToastGate(null)
      configureTransientNotice(null)
      configureOwnedNotices(null)
      try { host.dispose() } finally { disposeShellTools() }
    },
  }
}
