// The program keeps what is typed for a chosen chat until the page shows it. If
// the person leaves the chat before, the text goes into the chat's draft.
import * as vscode from 'vscode'
import * as kaminide from 'kaminide'
import { TypedText } from '@kamin/bridge-host/main/typed-text'
import type { BridgeHost } from './bridge-host'
import { sessionDraftKey } from './native-draft-chats'
import type { SessionsBridge } from './sessions-bridge'

export function typedCommands(host: Pick<BridgeHost, 'getDrafts'>, sessions: Pick<SessionsBridge, 'shown' | 'chatOf'>): vscode.Disposable[] {
  const typed = new TypedText(() => host.getDrafts())
  // A closed chat has no tab, but its draft is there as long as its session.
  const place = (kaminId: string) => sessions.chatOf(kaminId) ??
    (kaminide.sessions.all.some(session => session.id === kaminId) ? sessionDraftKey(kaminId) : undefined)
  return [
    vscode.commands.registerCommand('claude-bridge.showsSession', async (kaminId: unknown, detail?: unknown) => {
      if (typeof kaminId !== 'string' || !await sessions.shown.shows(kaminId)) return false
      return detail === 'tab' ? sessions.chatOf(kaminId) ?? false : true
    }),
    // False: the session is not known yet, or the disk refused. The program asks again.
    vscode.commands.registerCommand('claude-bridge.keepTyped', (kaminId: unknown, id: unknown, text: unknown, detail?: unknown) => {
      if (typeof kaminId !== 'string' || typeof id !== 'string' || typeof text !== 'string' || !id || !text) return false
      const chat = place(kaminId)
      return chat ? typed.keep(chat, id, text) : detail === 'recipient' ? 'missing' : false
    }),
    vscode.commands.registerCommand('claude-bridge.typedIsKept', () => TypedText.kept()),
  ]
}
