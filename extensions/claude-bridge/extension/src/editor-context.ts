//! Отдаём снимок редактора только вкладке этой сессии. На старом хосте
//! нет сведений о владельце файла, поэтому общий activeTextEditor не используем.
import * as kaminide from 'kaminide'
import type * as vscode from 'vscode'
import { ipcMain } from '@kaminide/host-compat'
import type { BridgeHost } from './bridge-host'
import type { SessionsBridge } from './sessions-bridge'

export function installEditorContext(
  host: BridgeHost, chats: Pick<SessionsBridge, 'chatOf' | 'sessionOf'>,
): vscode.Disposable {
  const sessions = kaminide.sessions
  const snapshot = (id: string) => sessions.getEditorSelection?.(id) ?? null
  ipcMain.handle('get-editor-selection', (_event, tabId: string) => {
    const id = chats.sessionOf(tabId)
    return id && chats.chatOf(id) === tabId ? { tabId, selection: snapshot(id) } : null
  })
  return sessions.onDidChangeEditorSelection?.(id => {
    const tabId = chats.chatOf(id)
    if (tabId && chats.sessionOf(tabId) === id) host.broadcast('editor-selection', tabId, snapshot(id))
  }) ?? { dispose() {} }
}
