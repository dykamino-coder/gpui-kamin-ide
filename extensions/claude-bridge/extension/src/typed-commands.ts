// The program keeps what is typed for a chosen chat until the page shows it. If
// the person leaves the chat before, the text goes into the chat's draft.
import * as vscode from 'vscode'
import { TypedText } from '@kamin/bridge-host/main/typed-text'
import type { BridgeHost } from './bridge-host'
import type { SessionsBridge } from './sessions-bridge'

export function typedCommands(host: Pick<BridgeHost, 'getDrafts'>, sessions: Pick<SessionsBridge, 'shown' | 'chatOf'>): vscode.Disposable[] {
  const typed = new TypedText(() => host.getDrafts())
  return [
    vscode.commands.registerCommand('claude-bridge.showsSession', (kaminId: unknown) =>
      typeof kaminId === 'string' && sessions.shown.shows(kaminId)),
    // False: the chat has no tab yet, or the disk refused. The program asks again.
    vscode.commands.registerCommand('claude-bridge.keepTyped', (kaminId: unknown, id: unknown, text: unknown) => {
      if (typeof kaminId !== 'string' || typeof id !== 'string' || typeof text !== 'string' || !id || !text) return false
      const tabId = sessions.chatOf(kaminId)
      return tabId ? typed.keep(tabId, id, text) : false
    }),
  ]
}