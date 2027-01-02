import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { PermissionDecision } from '../../shared/types'
import { written } from '@kamin/bridge-contracts/typed-keys'
import { TypedText, type ConsoleKeys } from '../typed-text'
import type { SessionsIpcContext } from './sessions'

/** What a person sends into a chat: text, keys, a stop, and the answers to its cards. */
export function registerSessionInputIpc(ctx: Pick<SessionsIpcContext, 'getTabManager' | 'claimedRestore' | 'getDrafts'>): void {
  const tm = ctx.getTabManager
  const typed = new TypedText(() => ctx.getDrafts?.())
  // ─── PTY / Terminal (per-tab) ──────────────────────
  ipcMain.on('session:interrupt', (_event: IpcMainEvent, tabId: string) => {
    tm()?.acts.interruptSession(tabId)
  })
  ipcMain.on('session:stop-dismiss', (_event: IpcMainEvent, tabId: string) => {
    tm()?.acts.dismissStop(tabId)
  })
  // Escape in the chat: stop the turn and return the queue (see escapeSession).
  ipcMain.on('session:escape', (_event: IpcMainEvent, tabId: string) => {
    tm()?.acts.escapeSession(tabId)
  })

  ipcMain.on('session:warm', (_event: IpcMainEvent, tabId: string) => {
    tm()?.acts.warmSession(tabId)
  })

  ipcMain.on('pty-input', (event: IpcMainEvent & { keys?: ConsoleKeys }, tabId: string, data: string) => {
    const tabs = tm()
    if (!tabs) return
    // The connection may go before the page hears of it. The person may also have
    // chosen the console of a chat that has none to write in.
    const forConsole = tabs.acts.consoleTakesText(tabId) || !written('', data)
    if (forConsole && tabs.acts.sendInput(tabId, data)) return
    if (event.keys) event.keys.notSent()
    else typed.notSent(tabId, data)
  })

  ipcMain.on(
    'pty-submit-text',
    (_event: IpcMainEvent, tabId: string, text: string, submissionId?: string, original?: unknown) => {
      tm()?.acts.submitText(tabId, text, submissionId, original)
    },
  )

  ipcMain.on(
    'submission-action',
    (
      _event: IpcMainEvent,
      tabId: string,
      id: string,
      action: import('@kamin/bridge-submissions').SubmissionAction,
      dialogEpoch?: string,
    ) => {
      tm()?.acts.submissionAction(tabId, id, action, dialogEpoch)
    },
  )

  ipcMain.on('pty-resize', (_event: IpcMainEvent, tabId: string, cols: number, rows: number) => {
    tm()?.acts.resize(tabId, cols, rows)
  })

  // ─── MCP permissions / responses ────────────────────
  ipcMain.on('permission-response', (_event: IpcMainEvent, requestId: string, decision: PermissionDecision, tabId?: unknown) => {
    tm()?.questions.respondPermission(requestId, decision, typeof tabId === 'string' ? tabId : undefined)
  })

  ipcMain.on('mcp-respond', (_event: IpcMainEvent, requestId: string, result: unknown) => {
    tm()?.questions.respondMcp(requestId, result)
  })

  ipcMain.on('mcp-deny', (_event: IpcMainEvent, requestId: string, reason: string) => {
    tm()?.questions.denyMcp(requestId, reason)
  })

  // ─── Elicitation ──────────────────────────────────
  ipcMain.on(
    'elicitation-response',
    (_event: IpcMainEvent, requestId: string, action: string, content?: Record<string, unknown>, tabId?: unknown) => {
      tm()?.questions.respondElicitation(requestId, action as 'accept' | 'deny' | 'dismiss', content ?? undefined,
        typeof tabId === 'string' ? tabId : undefined)
    },
  )

  // A composer takes back the drafts of its tab's refused messages, once each.
  ipcMain.handle('submission:claim-restores', (_event: IpcMainInvokeEvent, tabId: string, ids?: unknown) => {
    if (typeof tabId !== 'string') return []
    const wanted = Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined
    const claimed = tm()?.acts.claimRestores(tabId, wanted) ?? []
    for (const { id } of claimed) ctx.claimedRestore?.(tabId, id)
    return claimed
  })
}
