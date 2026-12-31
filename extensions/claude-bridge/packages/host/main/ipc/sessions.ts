import { forTabs } from '../config/reading-layout'
import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { TabManager } from '../tab-manager'
import { requestedTabId } from '../tab-id'
import type { ConfigStore } from '../config/store'
import type { NativeDrafts } from './drafts'
import { savedOpening } from '../config/saved-chat'
import { deleteConversationWithTabs } from '../conversation-delete'
import { activateSessionForTab } from '../../session-activation'
import { CHAT_CLOSED_UNCONFIRMED } from '../../delivery-returns'
import type { RecoverChat } from '../../message-ledgers'
import { clearDisplayedTab, forgetDisplayedTab, reportDisplayedTab } from '../../displayed-tab'
import { isAgentEngine, type ConnectionConfig, type ConnectionState, type PersistedTabState, type StartState } from '../../shared/types'
import { loadTabsState } from '../tabs-state-store'
import { registerConsoleIpc } from './console'
import { registerSessionEngineIpc } from './session-engine'
import { registerSessionExportIpc } from './session-export'
import { registerSessionHistoryIpc } from './session-history'
import { registerSessionInputIpc } from './session-input'

export interface SessionsIpcContext {
  configStore: ConfigStore
  getTabManager: () => TabManager | null
  getMainWindow: () => BrowserWindow | null
  getUserCwd: () => string | null
  afterOpening?: () => Promise<void>
  /** `tab:create` for the draft of a closed chat. */
  recover: RecoverChat
  claimedRestore?: (tabId: string, id: string) => void
  getDrafts?: () => NativeDrafts | undefined
  forgetDeliverySessions?: () => void
}

/** Why `config` cannot open a tab (and become the global config), or null. */
export function tabConfigProblem(config: unknown): string | null {
  if (!config || typeof config !== 'object') return 'a connection config is required'
  const { serverUrl, token } = config as Partial<ConnectionConfig>
  if (typeof serverUrl !== 'string' || !serverUrl.trim()) return 'serverUrl is required'
  if (typeof token !== 'string' || !token.trim()) return 'token is required'
  return null
}

export function registerSessionsIPC(ctx: SessionsIpcContext): void {
  const tm = ctx.getTabManager
  registerSessionInputIpc(ctx)
  registerConsoleIpc(tm)
  registerSessionEngineIpc(ctx)
  registerSessionHistoryIpc(ctx)
  registerSessionExportIpc(ctx)

  const requireTabs = () => {
    const manager = tm()
    if (!manager) throw new Error('Tab manager is not ready')
    return manager
  }

  ipcMain.on(
    'commands:action',
    (_event: IpcMainEvent, tabId: string, action: 'list' | 'stop' | 'output' | 'clear', id?: string) => {
      if (['list', 'stop', 'output', 'clear'].includes(action)) tm()?.getConnection(tabId)?.commandAction(action, id)
    },
  )

  // A tab's connection is its own: opening or resuming a chat never rewrites
  // the saved connection (only the settings do, through set-config). A tab
  // opened with another token used to become every later tab's token, and a
  // token the server refuses then locked every chat out.
  const prepareNew = (config: ConnectionConfig) => {
    const cwd = 'cwd' in config ? undefined : ctx.getUserCwd()
    const engine = isAgentEngine(config.engine) ? config.engine : ctx.configStore.getDefaultEngine()
    return { ...config, ...(cwd ? { cwd } : {}), engine }
  }

  // Only the workspace owns a persistent open set. Keep desktop calls synchronous.
  function opened(id: string): string | Promise<string> {
    return ctx.afterOpening ? ctx.afterOpening().then(() => id) : id
  }

  // ─── Tabs ──────────────────────────────────────────
  ipcMain.handle('tab:create', (_event: IpcMainInvokeEvent, config: ConnectionConfig & { backgroundDraft?: boolean }) => {
    const problem = tabConfigProblem(config)
    if (problem) throw new Error(`tab:create: ${problem}`)
    const { tabId: requested, backgroundDraft, ...tabConfig } = config
    const id = requestedTabId(requested)
    if (backgroundDraft === true) return ctx.recover(prepareNew(tabConfig), CHAT_CLOSED_UNCONFIRMED, id ?? undefined).then(opened)
    return opened(requireTabs().createTab(prepareNew(tabConfig), { ...(id && { id }) }))
  })

  ipcMain.on('tab:close', (_event: IpcMainEvent, tabId: string) => {
    forgetDisplayedTab(tabId) // else the gap check compares against a dead tab
    tm()?.closeTab(tabId)
  })

  // A switch made in the webview's own tab strip has to move the HOST's active
  // session too. It used to only move the Bridge tab, so the chat showed one
  // session while the session list, titlebar and every other host surface stayed
  // highlighting the one the user had just left — with nothing anywhere that
  // could detect or repair the split, since `setActiveSession` early-returns on
  // a repeat click and so re-selecting the session could not resync it either.
  //
  // No loop: the host's onActive calls `TabManager.switchTab` directly rather
  // than coming back through this channel, and `setActiveSession` is a no-op
  // when the session is already active.
  ipcMain.on('tab:switch', (_event: IpcMainEvent, tabId: string, request?: unknown) => {
    const tabs = tm()
    tabs?.switchTab(tabId, typeof request === 'string' && request.length <= 64 ? request : undefined)
    if (tabs?.getTab(tabId)) activateSessionForTab(tabId)
  })

  // The chat reporting what it has on screen. See displayed-tab.ts — a fact,
  // not a handshake: nothing waits on it.
  ipcMain.on('chat:bound', (_event: IpcMainEvent, tabId: string, seq?: number, generation?: number) => {
    if (tabId === '') clearDisplayedTab() // a page that has just begun shows nothing
    else if (typeof tabId === 'string') reportDisplayedTab(tabId, seq, generation)
  })

  ipcMain.handle('tab:list', () => {
    return tm()?.listTabs() ?? []
  })

  // The whole list with its revision: a view takes it when it starts listening
  // and when it is shown a tab it does not know (tab-list-sync.ts).
  ipcMain.handle('tab:list-snapshot', () => {
    return tm()?.tabListSnapshot() ?? { revision: 0, tabs: [] }
  })

  ipcMain.handle('tab:get-active', () => {
    return tm()?.getActiveTabId() ?? null
  })

  // A page's start in one reply. Each read below was its own round trip, asked
  // one after another and queued behind the page's other start reads, so a chat
  // learned which tab it shows only after ~2 s of traffic.
  ipcMain.handle('view:start', (): StartState => {
    const config = ctx.configStore.get()
    let persisted: PersistedTabState[] | null = []
    if (config.token) {
      try { persisted = loadTabsState(config.token) ?? [] } catch { persisted = null }
    }
    const active = tm()?.activeSwitch()
    const tabs = tm()?.listTabs() ?? []
    return {
      config, layout: forTabs(ctx.configStore.getLayout(), tabs), tabs, persisted, activeTabId: active?.tabId ?? null,
      ...(active ? { activeSwitch: { seq: active.seq, generation: active.generation, receipt: active.receipt } } : {}),
    }
  })

  // ─── Connection (legacy) ──────
  ipcMain.on('connect', (_event: IpcMainEvent, config: ConnectionConfig) => {
    // A send has no reply to carry an error: a partial config changes nothing.
    if (tabConfigProblem(config)) return
    tm()?.createTab(prepareNew(config))
  })

  ipcMain.on('disconnect', (_event: IpcMainEvent) => {
    tm()?.disconnectAll()
    ctx.forgetDeliverySessions?.()
  })

  ipcMain.on('tab:disconnect', (_event: IpcMainEvent, tabId: string) => {
    tm()?.disconnectTab(tabId)
  })

  ipcMain.on('session:choose-new', (_event: IpcMainEvent, tabId: string) => {
    tm()?.getConnection(tabId)?.chooseNewConversation()
  })
  ipcMain.on('session:retry-stored', (_event: IpcMainEvent, tabId: string) => {
    const tabs = tm()
    if (tabs?.getTab(tabId)?.waits === 'manual') tabs.reconnectTab(tabId)
    else tabs?.getConnection(tabId)?.retryStoredConversation()
  })

  ipcMain.on('tab:reconnect', (_event: IpcMainEvent, tabId: string) => {
    tm()?.reconnectTab(tabId)
  })

  ipcMain.handle('get-connection-state', (): ConnectionState => {
    const activeId = tm()?.getActiveTabId()
    return (
      (activeId && tm()?.getConnection(activeId)?.getState()) || {
        status: 'disconnected',
        authority: 'missing',
        authorityGeneration: 0,
        authoritySequence: 0,
        revision: 0,
      }
    )
  })

  // ─── Session Resume ───────────────────────────────
  ipcMain.handle(
    'session:resume',
    async (
      _event: IpcMainInvokeEvent,
      config: ConnectionConfig & {
        conversationId: string
        sessionLabel?: string
      },
    ) => {
      // Same rule as tab:create: a partial config is refused before the stored
      // server URL and token are replaced. A resume without them used to erase
      // both and leave the tab connecting forever (2026-12-08).
      const problem = tabConfigProblem(config)
      if (problem) throw new Error(`session:resume: ${problem}`)
      if (typeof config.conversationId !== 'string' || !config.conversationId.trim()) {
        throw new Error('session:resume: conversationId is required')
      }
      const { tabId: requested, ...resumeConfig } = config
      const id = requestedTabId(requested)
      const manager = requireTabs()
      const cwd = config.cwd || ctx.getUserCwd()
      if (cwd) resumeConfig.cwd = cwd
      const { label, permission } = savedOpening(ctx.configStore, config.conversationId)
      const resumed = manager.resumeSession({ ...resumeConfig, sessionLabel: resumeConfig.sessionLabel ?? label }, { ...(id ? { id } : {}), toRead: true, ...permission })
      return opened(resumed)
    },
  )

  ipcMain.handle('session:get-saved', () => {
    return ctx.configStore.getSavedSessions()
  })

  ipcMain.handle('session:remove-saved', async (_event: IpcMainInvokeEvent, conversationId: string) => {
    if (await ctx.configStore.removeSavedSession(conversationId) === false) throw new Error('Could not save the chat list')
  })

  // Resolves with the server's outcome: the renderer drops the chat only once
  // the server deleted it (a failed engine cleanup keeps the data). Needs no
  // connected chat: the client's token authorises the deletion. Its own open
  // chat is ended first, as the server deletes only a conversation no CLI runs.
  ipcMain.handle('session:delete-data', (_event: IpcMainInvokeEvent, conversationId: string) => {
    return deleteConversationWithTabs(ctx.configStore.get(), conversationId, tm())
  })
}
