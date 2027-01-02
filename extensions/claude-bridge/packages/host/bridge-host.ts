// BridgeHost — what a Bridge window runs, for every embedder: KaminIDE through
// its adapter (extension/src/bridge-host.ts), the browser workspace directly.
// The pages and their frames are PageHost's; here the services behind them are
// started and connected: chats, drafts, delivery state, connectors, plugins, sync.
import type { ProgramQuestion, ReviewVersion } from '@kamin/bridge-contracts/program-question'
import { putOffHookReview } from './main/sync/hook-approvals'
import { reportProgramReviews } from './main/sync/review-upload'
import { foundSources } from './main/sources/transfer'
import { putOff } from './main/sources/offer'
import { randomUUID } from 'node:crypto'
import * as vscode from 'vscode'
import { ipcMain, registerShimWindow, unregisterShimWindow, type BrowserWindow } from '@kaminide/host-compat'
import type { Leaving, LeftQuestions } from '@kamin/bridge-client/host'
import { ChatFolders } from './chat-folders'
import { chatNotices } from './chat-notices'
import { keepChatQuestions, questionChats, submitCard } from './chat-questions'
import { registerCoreIpc, wireConnectionCallbacks } from './core-ipc'
import { installIncidentDiagnostics } from './incident-diagnostics'
import { initBridgeState } from './main/bridge-state'
import { publishChangedComponents } from './main/components/open-chats'
import { ConfigStore } from './main/config/store'
import { setHookEmitConfigStore } from './main/hooks/emit-bridge-event'
import { registerConfigIPC } from './main/ipc/config'
import type { NativeDrafts } from './main/ipc/drafts'
import { registerHooksIPC } from './main/ipc/hooks'
import { registerLogsIPC } from './main/ipc/logs'
import { registerMarketplaceIPC } from './main/ipc/marketplaces'
import { registerMcpIPC } from './main/ipc/mcp'
import { registerSourcesIPC } from './main/ipc/sources'
import { registerMonitorsIPC } from './main/ipc/monitors'
import { registerExtensionsIPC } from './main/ipc/extensions'
import { registerPluginsIPC } from './main/ipc/plugins'
import { registerSessionsIPC } from './main/ipc/sessions'
import { registerSkillsAgentsIPC } from './main/ipc/skills-agents'
import { registerSyncIPC } from './main/ipc/sync'
import { registerTabsIPC } from './main/ipc/tabs'
import { registerHostTools, type HostTraits } from './main/ipc/host-tools'
import type { McpServerManager } from './main/mcp/manager'
import { disposeUiTools, planApprovalFor, setupUiTools } from './main/mcp/tools/ui-tools'
import { setToastRouteHandler } from './main/notifications/toast-window'
import { TabManager } from './main/tab-manager'
import { messageLedgers, type RecoverChat, type RecoverDraft } from './message-ledgers'
import { PageHost, type PageHostOptions } from './page-host'
import { PluginRuntime } from './plugin-runtime'
import { SessionConnectors } from './session-connectors'
import type { SubmissionStorage } from './submission-state'

export type { WebviewRole } from './attached-views'
export type { InboundMessage } from './page-invokes'

/** How an embedder sets up the host. */
export interface BridgeHostOptions extends Pick<PageHostOptions, 'partedPosts'> {
  openedConfig?: ConfigStore
  persistConnectionToken?: boolean
  afterOpening?: () => Promise<void>
  sessionInstructions?: (cwd?: string) => string
  /** What the embedding host is and has. */
  hostTraits: HostTraits
  /** The host runs on the user's own machine: sync shows its notices. */
  ownMachine?: boolean
  /** The embedder's default profile (its state is filed as such). */
  defaultProfile?: boolean
  /** Called once with the config store, before anything reads it. */
  prepareConfig?: (store: ConfigStore) => void
  /** Where the embedder files drafts and delivery state. Default (KaminIDE):
   *  by chat, since a tab gets a new id at every start. The browser host
   *  names its workspace and keeps the delivery state by tab in its own
   *  storage, restored at once (`restoreDelivery`). */
  ledgers?: { root: string; submissions: SubmissionStorage }
}

export class BridgeHost extends PageHost {
  private readonly configStore: ConfigStore
  protected readonly mcpManager: McpServerManager
  private readonly connectors: SessionConnectors
  private readonly plugins: PluginRuntime
  /** What chats without a tab still ask (chat-questions.ts). */
  private leftQuestions?: LeftQuestions
  private notices?: ReturnType<typeof chatNotices>
  private chatFolders?: ChatFolders
  private readonly releases: Array<() => unknown> = []
  /** For an embedder that opens its saved chats itself (the browser host). */
  readonly recoverDraft: RecoverDraft

  async deferQuestion(question: ProgramQuestion, review?: ReviewVersion): Promise<void> {
    if (question.kind === 'hooks') {
      if (review) putOffHookReview(question.id, review.hooks, review.approved)
      return
    }
    if (question.requested) return
    const source = foundSources().find(item => item.id === question.id)
    if (source) await putOff(source.id)
  }

  constructor(context: vscode.ExtensionContext, opts: BridgeHostOptions) {
    const storageDir = context.globalStorageUri.fsPath
    initBridgeState(storageDir, { isDefaultProfile: !!opts.defaultProfile })
    super(sink => new TabManager(sink, storageDir), { partedPosts: opts.partedPosts })
    const reviews = reportProgramReviews((owner, result) => {
      if (!result.ok) void vscode.window.showWarningMessage(
        `${owner}: your answer is saved here, but the server did not get it. Open chats may still use the previous permissions.`)
    })
    this.releases.push(reviews.dispose)
    const window = this.sink
    const tabs = this.tabManager
    // Let vendored code that broadcasts via BrowserWindow.getAllWindows()
    // (plugin-hook approval prompt) reach this host's pages.
    registerShimWindow(window)
    installIncidentDiagnostics(storageDir, (listener) => {
      ipcMain.on('diag:renderer-sample', (_event, sample: unknown) => listener(sample))
    })
    const config = this.configStore = opts.openedConfig ?? new ConfigStore(storageDir, opts.persistConnectionToken)
    opts.prepareConfig?.(config)
    setHookEmitConfigStore(config)
    const connectors = this.connectors = new SessionConnectors(window, tabs)
    this.mcpManager = connectors.manager
    const { drafts, submissions, recover, recoverDraft } = messageLedgers({
      history: () => config.getSavedSessions().map(s => s.conversationId),
      config: () => config.get(), tabs, broadcast: (channel, ...args) => this.broadcast(channel, ...args), ...opts.ledgers,
    })
    this.drafts = drafts
    this.submissions = submissions
    this.recoverDraft = recoverDraft
    tabs.hooks.submitMessage = (tab, text, id, accepted, mode) => accepted
      ? submitCard(tabs, submissions, tab, text, id, accepted, mode) : submissions.submitMessage(tab, text, id)
    this.plugins = new PluginRuntime(window, tabs, config, connectors.manager)
    this.registerPages(window, context, { ...opts, recover })
    this.followTabs(drafts)
    this.leftQuestions = keepChatQuestions(tabs, submissions, drafts)
    this.describeSessions(opts)
    wireConnectionCallbacks(tabs, config)
    this.releases.push(publishChangedComponents(tabs),
      config.history.onDidChange(() => { submissions.pruneRecords(); this.broadcast('saved-sessions:changed') }))
    const notices = this.notices = chatNotices(tabs, () => this.chatVisible(), () => this.openQuestions())
    submissions.onQuestions(() => notices.update())
    const chatFolders = this.chatFolders = new ChatFolders(tabs, this.plugins.folderBack)
    this.releases.push(() => chatFolders.dispose())
    const folders = vscode.workspace?.onDidChangeWorkspaceFolders?.(() => this.folderChanged())
    this.releases.push(() => folders?.dispose())
    // AskUserQuestion/ExitPlanMode wait for their card; the answer is the tool result.
    setupUiTools(window, () => tabs.getActiveTabId(),
      tabId => planApprovalFor(() => tabs.getConnection(tabId)),
      tabId => tabs.getConnection(tabId)?.selectPermissionMode('readOnly') ?? false, questionChats(tabs, submissions))
    this.releases.push(() => disposeUiTools(window))
  }

  getConfigStore(): ConfigStore { return this.configStore }

  override broadcast(channel: string, ...args: unknown[]): void {
    this.leftQuestions?.observe(channel, args)
    super.broadcast(channel, ...args)
    this.chatFolders?.observe(channel, args)
    if (channel === 'session:activity' || channel === 'tab:closed') this.notices?.observe(channel, args)
    if (channel === 'tab:switched') this.notices?.update()
  }

  override setWebviewVisible(webview: vscode.Webview, visible: boolean): void {
    super.setWebviewVisible(webview, visible)
    this.notices?.update()
  }

  /** Whether the person can see the chat in a page that is shown and gets its events. */
  setChatVisible(webview: vscode.Webview, visible: boolean): void {
    this.views.coverChat(webview, !visible)
    this.notices?.update()
  }

  /** The handlers behind the pages' calls. */
  private registerPages(window: BrowserWindow, context: vscode.ExtensionContext, { ownMachine, afterOpening, recover }: BridgeHostOptions & { recover: RecoverChat }): void {
    const { configStore, tabManager: tabs, mcpManager: connectors } = this
    const config = () => configStore.get()
    const getTabManager = () => tabs
    const getUserCwd = () => vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? null
    const getProjectPaths = () => {
      const cwd = getUserCwd()
      return [...tabs.getDistinctCwds(), ...(cwd ? [cwd] : [])]
    }
    const shared = {
      configStore, getTabManager, getUserCwd, getMainWindow: () => window, getDrafts: () => this.drafts,
      forgetDeliverySessions: () => this.forgetDeliverySessions(),
      claimedRestore: (tabId: string, id: string) => {
        if (this.submissions?.keptDraft(tabId, id))
          this.broadcast('session:submission', tabId, { id, state: 'cancelled', rejected: true, kept: null })
      },
    }
    registerSessionsIPC({ ...shared, afterOpening, recover })
    registerConfigIPC(shared)
    registerTabsIPC({ configStore })
    registerSkillsAgentsIPC({ getTabManager, getUserCwd })
    registerHooksIPC({ configStore, getProjectPaths })
    registerMcpIPC({
      config, getMcpServerManager: () => connectors,
      openUrlInBrowser: async (url: string) => { if (await vscode.env.openExternal(vscode.Uri.parse(url)) === false) throw new Error('Authorization page was not opened') },
    })
    registerMonitorsIPC()
    const reloadPlugins = registerPluginsIPC({
      reloadPluginRuntime: this.plugins.reload, compatibility: { config, servers: () => connectors.getServers() },
    })
    registerSourcesIPC({ reload: reloadPlugins, firstUse: configStore.firstUse, tell: at => { this.broadcast('sources:progress', at) } })
    this.releases.push(registerMarketplaceIPC(() => window, reloadPlugins), registerLogsIPC(window), registerExtensionsIPC({
      connectors, folder: getUserCwd, restartPlugins: this.plugins.restart, configStore, getProjectPaths,
      engineOf: (tabId) => tabs.getConnection(tabId)?.getEngine(),
    }))
    registerSyncIPC({ configStore, getProjectPaths, storageDir: context.globalStorageUri.fsPath, notices: !!ownMachine })
    registerCoreIpc(context, configStore, tabs)
    ipcMain.on('bridge:regenerate-title', (_event, tabId: unknown) => {
      if (typeof tabId === 'string' && tabs.getTab(tabId)) this.titleRequested(tabId)
    })
    ipcMain.on('toolusage:open', (_event, name: unknown) => this.openToolUsage(name))
    // Whether a toast shows while the window is away is KaminIDE's own setting.
    setToastRouteHandler((payload) => this.broadcast('toast:route', payload))
  }

  /** What starts with a chat's session and ends with the chat. */
  private followTabs(drafts: NativeDrafts): void {
    const { tabManager: tabs } = this
    const closing = tabs.onTabClosing
    tabs.onTabClosing = (tab) => {
      closing?.(tab)
      this.plugins.stopped(tab.id)
      // A closed chat's draft goes with it, once the chat has left the list.
      queueMicrotask(() => drafts.prune())
    }
    const signedIn = tabs.hooks.onAuthenticated
    tabs.hooks.onAuthenticated = (connection) => {
      if (this.disposed) return
      signedIn?.(connection)
      const info = tabs.listTabs().find(({ id }) => tabs.getConnection(id) === connection)
      const tab = info && tabs.getTab(info.id)
      if (!tab || tab.connection !== connection) return
      this.plugins.started(tab)
      this.connectors.offer(tab)
    }
  }

  /** What every session is told of this host when it is created. */
  private describeSessions({ hostTraits, sessionInstructions }: BridgeHostOptions): void {
    const { hooks } = this.tabManager
    hooks.hostTools = registerHostTools(hostTraits)
    // The user's standing instructions are APPENDED server-side to the technical
    // prompt. Read for each session, so an edit takes effect on the next one and
    // follows the CURRENT token (the store keys them by token).
    hooks.getBasePrompt = (cwd) => [this.configStore.getBasePrompt(), sessionInstructions?.(cwd)].filter(Boolean).join('\n\n')
  }

  /** The embedder's own delivery storage (`ledgers.submissions`): its restored
   *  tabs get back what they had on its way. */
  flushChatRecords() { return this.submissions?.flushRecords() ?? true }

  restoreDelivery(tabIds: Set<string>): void {
    for (const { tabId, draft } of this.submissions?.restore(tabIds) ?? []) this.drafts?.clearSent(tabId, draft)
  }

  /** Every session ended at once: no receipt, queue or card of them stays. */
  forgetDeliverySessions(): void {
    this.submissions?.forgetSessions()
  }

  /** Ask the chat for a new title; false when it cannot take a message now. */
  regenerateTitle(tabId: string): boolean | Promise<boolean> {
    if (this.tabManager.getTab(tabId)?.connection.isIdentityHeld() !== false) return false
    return this.submissions?.submitMessage(tabId, '/rename', randomUUID()).catch(() => false) ?? false
  }

  /** A page asked for a new title of a chat (an embedder may route it). */
  protected titleRequested(tabId: string): void { void this.regenerateTitle(tabId) }

  readonly openToolUsage = (name: unknown): void => {
    if (typeof name === 'string' && name.trim()) this.broadcast('toolusage-open', name)
  }

  protected override stopServices(leaving?: Leaving): void {
    for (const release of this.releases) release()
    this.plugins.dispose()
    this.tabManager.dispose(leaving)
    this.connectors.dispose()
    unregisterShimWindow(this.sink)
  }
}
