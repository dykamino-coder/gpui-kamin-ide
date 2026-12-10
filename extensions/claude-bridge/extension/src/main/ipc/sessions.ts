import { ipcMain, type BrowserWindow, type IpcMainEvent, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import fs from 'fs'
import path from 'path'
import type { TabManager } from '../tab-manager'
import { requestedTabId } from '../tab-id'
import type { ConfigStore } from '../config/store'
import { ConnectionManager } from '../ws/connection-manager'
import { closeConversationTabs, deleteConversationOnServer } from '../conversation-delete'
import { updateUiToolsActiveTab } from '../mcp/tools/ui-tools'
import { activateSessionForTab } from '../../session-activation'
import { reportDisplayedTab, forgetDisplayedTab } from '../../displayed-tab'
import { isAgentEngine, type ConnectionConfig, type PermissionDecision, type PersistedTabState, type StartState } from '../../shared/types'
import { loadTabsState } from '../tabs-state-store'

export interface SessionsIpcContext {
  configStore: ConfigStore
  getTabManager: () => TabManager | null
  getMainWindow: () => BrowserWindow | null
  getUserCwd: () => string | null
  /** Every session ended at once: the host's receipts, queues and cards of them go. */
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
  const tm = () => ctx.getTabManager()

  ipcMain.on(
    'commands:action',
    (_event: IpcMainEvent, tabId: string, action: 'list' | 'stop' | 'output' | 'clear', id?: string) => {
      if (['list', 'stop', 'output', 'clear'].includes(action)) tm()?.getConnection(tabId)?.commandAction(action, id)
    },
  )

  // ─── Tabs ──────────────────────────────────────────
  ipcMain.handle('tab:create', (_event: IpcMainInvokeEvent, config: ConnectionConfig) => {
    // The server URL and token of a new tab also become the global config.
    // A partial config used to be written as is: `createTab({})` erased the
    // stored token, and every later new chat failed silently (acceptance
    // 2026-11-12). It is now an error for the caller, and nothing changes.
    const problem = tabConfigProblem(config)
    if (problem) throw new Error(`tab:create: ${problem}`)
    const userCwd = ctx.getUserCwd()
    if (!('cwd' in config) && userCwd) {
      config.cwd = userCwd
    }
    // A new chat opens on the user's main agent unless the caller chose one.
    if (!isAgentEngine(config.engine)) config.engine = ctx.configStore.getDefaultEngine()
    ctx.configStore.set({
      ...ctx.configStore.get(),
      serverUrl: config.serverUrl,
      token: config.token,
    })
    // The caller mints the id, so it can target this tab even when the reply
    // is lost or arrives after its own timeout (never "whatever is active").
    const { tabId: requested, ...tabConfig } = config
    const id = requestedTabId(requested)
    const tabId = tm()?.createTab(tabConfig, id ? { id } : {}) ?? null
    if (tabId) updateUiToolsActiveTab(tabId)
    return tabId
  })

  ipcMain.on('tab:close', (_event: IpcMainEvent, tabId: string) => {
    forgetDisplayedTab(tabId) // else the gap check compares against a dead tab
    tm()?.closeTab(tabId)
    updateUiToolsActiveTab(tm()?.getActiveTabId() ?? null)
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
  ipcMain.on('tab:switch', (_event: IpcMainEvent, tabId: string) => {
    tm()?.switchTab(tabId)
    updateUiToolsActiveTab(tabId)
    activateSessionForTab(tabId)
  })

  // The chat reporting what it has on screen. See displayed-tab.ts — a fact,
  // not a handshake: nothing waits on it.
  ipcMain.on('chat:bound', (_event: IpcMainEvent, tabId: string) => {
    if (typeof tabId === 'string' && tabId) reportDisplayedTab(tabId)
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
    return { config, tabs: tm()?.listTabs() ?? [], persisted, activeTabId: tm()?.getActiveTabId() ?? null }
  })

  // A composer takes back the drafts of its tab's refused messages, once each.
  ipcMain.handle('submission:claim-restores', (_event: IpcMainInvokeEvent, tabId: string, ids?: unknown) => {
    if (typeof tabId !== 'string') return []
    const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined
    return tm()?.claimRestores(tabId, wanted) ?? []
  })

  // ─── Connection (legacy) ──────
  ipcMain.on('connect', (_event: IpcMainEvent, config: ConnectionConfig) => {
    // A send has no reply to carry an error: a partial config changes nothing.
    if (tabConfigProblem(config)) return
    const userCwd = ctx.getUserCwd()
    if (!('cwd' in config) && userCwd) {
      config.cwd = userCwd
    }
    // A new chat opens on the user's main agent unless the caller chose one.
    if (!isAgentEngine(config.engine)) config.engine = ctx.configStore.getDefaultEngine()
    ctx.configStore.set({
      ...ctx.configStore.get(),
      serverUrl: config.serverUrl,
      token: config.token,
    })
    tm()?.createTab(config)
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
    tm()?.getConnection(tabId)?.retryStoredConversation()
  })

  ipcMain.on('tab:reconnect', (_event: IpcMainEvent, tabId: string) => {
    tm()?.reconnectTab(tabId)
  })

  ipcMain.handle('get-connection-state', () => {
    const mgr = tm()
    const activeId = mgr?.getActiveTabId()
    if (!activeId)
      return {
        status: 'disconnected',
        authority: 'missing',
        authorityGeneration: 0,
        authoritySequence: 0,
        revision: 0,
      }
    return (
      mgr?.getConnectionState(activeId) ?? {
        status: 'disconnected',
        authority: 'missing',
        authorityGeneration: 0,
        authoritySequence: 0,
        revision: 0,
      }
    )
  })

  // ─── PTY / Terminal (per-tab) ──────────────────────
  ipcMain.on('session:interrupt', (_event: IpcMainEvent, tabId: string) => {
    tm()?.interruptSession(tabId)
  })
  // Escape in the chat: stop the turn and return the queue (see escapeSession).
  ipcMain.on('session:escape', (_event: IpcMainEvent, tabId: string) => {
    tm()?.escapeSession(tabId)
  })

  ipcMain.on('session:warm', (_event: IpcMainEvent, tabId: string) => {
    tm()?.warmSession(tabId)
  })

  ipcMain.on('pty-input', (_event: IpcMainEvent, tabId: string, data: string) => {
    tm()?.sendInput(tabId, data)
  })

  ipcMain.on(
    'pty-submit-text',
    (_event: IpcMainEvent, tabId: string, text: string, submissionId?: string, original?: unknown) => {
      tm()?.submitText(tabId, text, submissionId, original)
    },
  )

  ipcMain.on(
    'submission-action',
    (
      _event: IpcMainEvent,
      tabId: string,
      id: string,
      action: 'cancel' | 'push' | 'interrupt' | 'steer' | 'close-dialog' | 'dismiss',
      dialogEpoch?: string,
    ) => {
      tm()?.submissionAction(tabId, id, action, dialogEpoch)
    },
  )

  ipcMain.on('pty-resize', (_event: IpcMainEvent, tabId: string, cols: number, rows: number) => {
    tm()?.resize(tabId, cols, rows)
  })

  // A view's console has drawn the tab's output up to a mark (null: it no
  // longer draws it). The server holds the CLI for the slowest view.
  ipcMain.on('pty-drawn', (event: IpcMainEvent, tabId: unknown, mark: unknown) => {
    if (typeof tabId !== 'string') return
    tm()?.terminalDrawn(tabId, event.view ?? event.sender, mark)
  })

  // ─── MCP permissions / responses ────────────────────
  ipcMain.on('permission-response', (_event: IpcMainEvent, requestId: string, decision: PermissionDecision, tabId?: unknown) => {
    tm()?.respondPermission(requestId, decision, typeof tabId === 'string' ? tabId : undefined)
  })

  ipcMain.on('mcp-respond', (_event: IpcMainEvent, requestId: string, result: unknown) => {
    tm()?.respondMcp(requestId, result)
  })

  ipcMain.on('mcp-deny', (_event: IpcMainEvent, requestId: string, reason: string) => {
    tm()?.denyMcp(requestId, reason)
  })

  // ─── Elicitation ──────────────────────────────────
  ipcMain.on(
    'elicitation-response',
    (_event: IpcMainEvent, requestId: string, action: string, content?: Record<string, unknown>, tabId?: unknown) => {
      tm()?.respondElicitation(requestId, action as 'accept' | 'deny' | 'dismiss', content,
        typeof tabId === 'string' ? tabId : undefined)
    },
  )

  // ─── Permission mode / effort / model ─────────────
  function activeMenuConnection(tabId: string) {
    const manager = tm()
    return manager && manager.getActiveTabId() === tabId ? manager.getConnection(tabId) : undefined
  }

  ipcMain.on(
    'change-permission-mode',
    (_event: IpcMainEvent, tabId: string, mode: string, sessionId?: string | null, workspaceOnly?: boolean) => {
      const conn = activeMenuConnection(tabId)
      // A chat with no session yet (dormant, restored) names none; the page's
      // IPC carries that missing id as null. A choice made for an earlier
      // session is not applied to another.
      if (conn && (sessionId == null || sessionId === conn.getSessionId()))
        conn.selectPermissionMode(mode, workspaceOnly)
    },
  )

  ipcMain.on(
    'claude:change-permission-mode',
    (_event: IpcMainEvent, tabId: string, sessionId: string, mode: string) => {
      activeMenuConnection(tabId)?.changeClaudePermissionMode(mode, sessionId)
    },
  )

  ipcMain.on('codex:change-collaboration', (_event: IpcMainEvent, tabId: string, sessionId: string, mode: string) => {
    activeMenuConnection(tabId)?.changeCodexCollaboration(mode, sessionId)
  })

  ipcMain.on('change-effort', (_event: IpcMainEvent, tabId: string, effort: string) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) conn.changeEffort(effort)
  })

  ipcMain.on(
    'change-model',
    (_event: IpcMainEvent, tabId: string, model: string, engine?: unknown, shownTurn?: unknown) => {
      tm()?.changeModel(tabId, model, isAgentEngine(engine) ? engine : undefined, shownTurn)
    },
  )

  // The model list of an engine without its own selector request (reply: engine:models).
  ipcMain.on('engine:models', (_event: IpcMainEvent, tabId: string, engine: unknown, preferences?: unknown) => {
    if (isAgentEngine(engine)) tm()?.requestEngineModels(tabId, engine, preferences === true)
  })

  // ─── Agent engine (Claude / ChatGPT via codex) ─────
  // The server owns the main agent; the store keeps the last answer so the
  // first new chat after a restart opens on it before any socket replies.
  const prevAgentPreferences = ConnectionManager.onAgentPreferences
  ConnectionManager.onAgentPreferences = (tabId, engine) => {
    prevAgentPreferences?.(tabId, engine)
    ctx.configStore.setDefaultEngine(engine)
  }

  ipcMain.on('codex:models', (_event: IpcMainEvent, tabId: string) => {
    tm()?.getConnection(tabId)?.requestCodexModels()
  })

  ipcMain.on('agent:set-default-engine', (_event: IpcMainEvent, tabId: string, engine: unknown) => {
    if (!isAgentEngine(engine)) return
    ctx.configStore.setDefaultEngine(engine)
    tm()?.getConnection(tabId)?.setDefaultEngine(engine)
  })

  ipcMain.handle('get-tab-model', (_event: IpcMainInvokeEvent, tabId: string) => {
    const conn = tm()?.getConnection(tabId)
    return conn?.getLastModel() ?? null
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
      const userCwd = ctx.getUserCwd()
      if (!config.cwd && userCwd) {
        config.cwd = userCwd
      }
      ctx.configStore.set({
        ...ctx.configStore.get(),
        serverUrl: config.serverUrl,
        token: config.token,
      })
      // History callers need not carry the label. Seed it before the server's
      // conversation-id confirmation saves this tab back into history.
      const saved = ctx.configStore
        .getSavedSessions()
        .find((session) => session.conversationId === config.conversationId)
      // Same contract as tab:create: the caller names the tab it will target.
      const { tabId: requested, ...resumeConfig } = config
      const id = requestedTabId(requested)
      return (
        tm()?.resumeSession(
          {
            ...resumeConfig,
            sessionLabel: config.sessionLabel ?? saved?.label,
          },
          id ? { id } : {},
        ) ?? null
      )
    },
  )

  ipcMain.handle('session:get-saved', () => {
    return ctx.configStore.getSavedSessions()
  })

  ipcMain.handle('session:remove-saved', (_event: IpcMainInvokeEvent, conversationId: string) => {
    ctx.configStore.removeSavedSession(conversationId)
  })

  // Resolves with the server's outcome: the renderer drops the chat only once
  // the server deleted it (a failed engine cleanup keeps the data). Needs no
  // connected chat: the client's token authorises the deletion. Its own open
  // chat is ended first, as the server deletes only a conversation no CLI runs.
  ipcMain.handle('session:delete-data', (_event: IpcMainInvokeEvent, conversationId: string) => {
    const tabs = tm()
    if (tabs) closeConversationTabs(tabs, conversationId)
    return deleteConversationOnServer(ctx.configStore.get(), conversationId, () => tabs?.getFirstConnection() ?? null)
  })

  // ─── Session Tree (re-send cached tree on renderer request) ───────────────
  // БЕЗ реплея JSONL: канал зовётся из useInit КАЖДОЙ страницы (включая все
  // customize-настройки) и реплей ВСЕХ табов здесь давал ~150 чанков × все
  // вью — «каждая страница настроек грузится 10 секунд» + гигабайты
  // транзиентных строк в хосте. Реплей живёт на своём канале
  // jsonl:request-replay, который зовут только панели, которым он нужен.
  ipcMain.on('tree:request', (event) => {
    if (ConnectionManager.lastTree) {
      if (ConnectionManager.enrichTree) {
        ConnectionManager.enrichTree(ConnectionManager.lastTree as any[])
      }
      event.sender.send('tree-update', ConnectionManager.lastTree)
    }
  })

  // ─── JSONL Replay (after renderer reload) ────────────────
  // A `tabId` targets ONE session. The renderer drops background tabs' entries
  // to keep the shared WebView2 renderer under its memory ceiling and refills
  // the tab it activates — replaying every open session for that would re-push
  // the very transcripts eviction just freed. No tabId = the reload case, where
  // the renderer really did lose everything.
  ipcMain.on('jsonl:request-replay', (event: unknown, tabId?: string) => {
    const mgr = tm()
    if (!mgr) return
    // The replay goes to the view that asked (BridgeHost names it `to`), not to
    // every view: each page asks on load, and a broadcast answer sent every
    // transcript to every panel once per asking page.
    const { to, replay } = (event ?? {}) as {
      to?: (channel: string, ...args: unknown[]) => void
      replay?: (tabId: string, mirrorPainted: boolean) => void
    }
    const ids = typeof tabId === 'string' && tabId ? [tabId] : mgr.listTabs().map((t) => t.id)
    for (const id of ids) {
      const conn = mgr.getConnection(id)
      if (!conn) {
        // The webview asked for a tab this run does not have (a stale id from a
        // previous app run, or a tab torn down mid-request). Silence here left
        // the chat's load-cover spinning forever — answer with an explicit
        // "nothing will come" so the viewer settles into the empty state.
        const status = { status: 'watching', replayComplete: true, unknownTab: true }
        if (to) { to('jsonl-status', id, status); continue }
        const win = ctx.getMainWindow()
        if (win && !win.isDestroyed()) {
          win.webContents.send('jsonl-status', id, status)
        }
        continue
      }
      // The usage chip (limits, context) arrives only when the CLI's status
      // line changes; a reloaded page gets the last one back with the replay.
      conn.resendUsage(to)
      // Paint from the local copy FIRST — it is a disk read, not a download —
      // then let the in-memory replay land on top. The renderer dedups on uuid,
      // so the overlap is free; what the user gets is a chat that is already
      // there instead of a spinner. An empty or untrusted mirror simply serves
      // nothing and the path below is unchanged.
      void conn
        .replayFromMirror(undefined, to)
        .then((painted) => {
          if (replay) replay(id, painted > 0)
          else conn.replayJsonlToRenderer({ mirrorPainted: painted > 0 })
        })
        .catch(() => {
          if (replay) replay(id, false)
          else conn.replayJsonlToRenderer()
        })
    }
  })

  // ─── JSONL older-page (scroll-up for the windowed store) ───────────────
  // The webview holds only a recent window; when the reader scrolls to the top
  // it asks for the page just before its oldest held byte offset. Served from
  // the local mirror (disk, not network), delivered on `jsonl:older-page`.
  ipcMain.on('jsonl:load-older', (_event: IpcMainEvent, tabId: string, beforePos: number, count: number) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadOlderPage(beforePos, count)
  })

  // Full compact-boundary index (all segments, from the disk mirror), delivered
  // on `jsonl:boundaries-result`.
  ipcMain.on('jsonl:boundaries', (_event: IpcMainEvent, tabId: string) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadBoundaries()
  })

  // Load one archived compact segment by timestamp range, delivered on
  // `jsonl:segment-page`; the renderer replaces its window with it.
  ipcMain.on('jsonl:load-segment', (_event: IpcMainEvent, tabId: string, fromTs: string, toTs: string) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadSegment(fromTs, toTs)
  })

  ipcMain.on('jsonl:subagent-select', (_event: IpcMainEvent, tabId: string, agentId: string | null) => {
    tm()?.getConnection(tabId)?.selectSubagent(agentId)
  })

  // Применения тула для инлайн-просмотра в панели Tools (панельный стор —
  // только plan/todo-срез, полные записи живут в кэше хоста).
  ipcMain.handle('toolusage:entries', (_event: IpcMainInvokeEvent, tabId: string, toolName: string) => {
    const conn = tm()?.getConnection(tabId)
    return conn && typeof toolName === 'string' ? conn.toolUsageEntries(toolName) : []
  })

  // ─── JSONL Download ─────────────────────────────────────
  ipcMain.handle('jsonl:download', async (_event: IpcMainInvokeEvent, tabId: string, agentId?: string) => {
    const conn = tm()?.getConnection(tabId)
    if (!conn) return { success: false, error: 'No connection' }

    // ASK WHERE FIRST, fetch second. The transcript used to be pulled over the
    // WS before the dialog opened — on a big session that's megabytes and
    // SECONDS during which the button looks dead and no save window appears,
    // and if the user then cancelled, the whole transfer was wasted. The
    // server names the file `basename(jsonlPath)` = `<conversationId>.jsonl`,
    // which we already know locally, so the dialog needs nothing from it.
    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const convId = conn.getConversationId()
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath:
        agentId && /^[a-zA-Z0-9_-]{1,128}$/.test(agentId)
          ? `${agentId}.jsonl`
          : convId
            ? `${convId}.jsonl`
            : 'session.jsonl',
      filters: [{ name: 'JSONL', extensions: ['jsonl'] }],
    })
    if (canceled || !filePath) return { success: false, error: 'Cancelled' }

    const result = await conn.requestJsonlDownload(agentId)
    if (result.error || !result.content) {
      return { success: false, error: result.error || 'No content' }
    }

    // Async write: a big transcript is megabytes, and writeFileSync blocked the
    // extension host's event loop for the whole flush.
    await fs.promises.writeFile(filePath, result.content, 'utf-8')
    return { success: true, filePath }
  })

  // ─── Bulk export: every transcript for the current token → a chosen folder ──
  // Pull each file in byte-range BATCHES (not one WS message like jsonl:download,
  // which times out on a big transcript) straight from the server's HTTP API,
  // which scopes the listing + every range to the caller's own token.
  ipcMain.handle('jsonl:download-all', async () => {
    const cfg = ctx.configStore.get()
    if (!cfg.token) return { success: false, error: 'No token configured' }
    // The server URL is a ws(s):// endpoint; the export API is HTTP on the same host.
    const httpBase = cfg.serverUrl.replace(/^ws(s?):\/\//i, 'http$1://').replace(/\/+$/, '')
    const headers = { Authorization: `Bearer ${cfg.token}` }

    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const picked = await dialog.showOpenDialog({
      title: 'Choose a folder for the exported session logs',
      properties: ['openDirectory', 'createDirectory'],
    })
    if (picked.canceled || !picked.filePaths[0]) return { success: false, error: 'Cancelled' }
    const dir = picked.filePaths[0]

    let transcripts: { conversationId: string; size: number }[]
    try {
      const res = await fetch(`${httpBase}/api/dashboard/transcripts`, {
        headers,
      })
      if (!res.ok)
        return {
          success: false,
          error: `List failed (HTTP ${String(res.status)})`,
        }
      transcripts =
        (
          (await res.json()) as {
            transcripts?: { conversationId: string; size: number }[]
          }
        ).transcripts ?? []
    } catch (err) {
      return {
        success: false,
        error: `List failed: ${err instanceof Error ? err.message : String(err)}`,
      }
    }
    if (transcripts.length === 0) return { success: true, dir, count: 0 }

    const BATCH = 4 * 1024 * 1024 // 4MB per range request — well under the server cap
    let done = 0
    const errors: string[] = []
    for (const t of transcripts) {
      // conversationId is a CLI-minted UUID (the JSONL basename) — no path
      // separators — but basename() defends the write path regardless.
      const outPath = path.join(dir, `${path.basename(t.conversationId)}.jsonl`)
      try {
        const fh = await fs.promises.open(outPath, 'w')
        try {
          let offset = 0
          // size can be stale (the file may have grown); loop until a short/empty
          // range says we've reached the end, not just until the listed size.
          for (;;) {
            const url = `${httpBase}/api/dashboard/transcripts/${encodeURIComponent(t.conversationId)}?offset=${String(offset)}&len=${String(BATCH)}`
            const res = await fetch(url, { headers })
            if (!res.ok) throw new Error(`HTTP ${String(res.status)} at offset ${String(offset)}`)
            const chunk = Buffer.from(await res.arrayBuffer())
            if (chunk.length === 0) break
            await fh.write(chunk)
            offset += chunk.length
            win.webContents.send('jsonl:download-all-progress', {
              fileIndex: done,
              fileTotal: transcripts.length,
              conversationId: t.conversationId,
              bytes: offset,
              size: t.size,
            })
            if (chunk.length < BATCH) break // last (short) range
          }
        } finally {
          await fh.close()
        }
      } catch (err) {
        errors.push(`${t.conversationId}: ${err instanceof Error ? err.message : String(err)}`)
      }
      done++
      win.webContents.send('jsonl:download-all-progress', {
        fileIndex: done,
        fileTotal: transcripts.length,
        conversationId: t.conversationId,
        bytes: t.size,
        size: t.size,
      })
    }
    if (errors.length > 0) {
      return {
        success: false,
        dir,
        count: done - errors.length,
        error: `${String(errors.length)}/${String(transcripts.length)} failed: ${errors.slice(0, 3).join('; ')}`,
      }
    }
    return { success: true, dir, count: transcripts.length }
  })

  // ─── Session diagnostic → file ──────────────────────────
  // The webview collects the dump (it owns the chat store) and hands it here to
  // land on disk. It used to go to the CLIPBOARD, which is the wrong medium for
  // this: a big session's dump is megabytes of JSON — awkward to paste, easy to
  // truncate, and gone the moment anything else is copied. A file can just be
  // attached to a report.
  ipcMain.handle('diag:save', async (_event: IpcMainInvokeEvent, fileName: string, content: string) => {
    const { dialog } = await import('@kaminide/host-compat')
    const win = ctx.getMainWindow()
    if (!win) return { success: false, error: 'No main window' }
    const { canceled, filePath } = await dialog.showSaveDialog(win, {
      defaultPath: fileName,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    })
    if (canceled || !filePath) return { success: false, error: 'Cancelled' }
    await fs.promises.writeFile(filePath, content, 'utf-8')
    return { success: true, filePath }
  })
}
