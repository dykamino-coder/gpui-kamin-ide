import { isModelSelection } from '@kamin/bridge-contracts/agent-preferences'
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import { isAgentEngine } from '../../shared/types'
import type { SessionsIpcContext } from './sessions'

/** What a chat runs with: agent, model, effort, permission mode. */
export function registerSessionEngineIpc(ctx: Pick<SessionsIpcContext, 'getTabManager' | 'configStore'>): void {
  const tm = ctx.getTabManager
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
    tm()?.acts.changeEffort(tabId, effort)
  })

  ipcMain.on('change-model',
    (_event: IpcMainEvent, tabId: string, model: string, engine?: unknown, shownTurn?: unknown) => {
      if (isModelSelection(model, engine)) tm()?.acts.changeModel(tabId, model, engine, shownTurn)
    },
  )

  // The model list of an engine without its own selector request (reply: engine:models).
  ipcMain.on('engine:models', (_event: IpcMainEvent, tabId: string, engine: unknown, preferences?: unknown) => {
    if (isAgentEngine(engine)) tm()?.acts.requestEngineModels(tabId, engine, preferences === true)
  })

  // ─── Agent engine (Claude / ChatGPT via codex) ─────
  // The server owns the main agent; the store keeps the last answer so the
  // first new chat after a restart opens on it before any socket replies.
  const tabHooks = tm()?.hooks
  const prevAgentPreferences = tabHooks?.onAgentPreferences
  if (tabHooks) tabHooks.onAgentPreferences = (tabId, engine) => {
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
}
