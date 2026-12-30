import * as vscode from 'vscode'
import type { Modal, WindowApi } from 'kaminide'
import type { ProgramQuestion, QuestionReply, QuestionEnd } from '@kamin/bridge-contracts/program-question'
import type { BridgeHost } from './bridge-host'
import { loadWebviewHtml, PAGES_DIR } from './webview-html'

interface Entry {
  modal: Modal
  waiting: Map<vscode.Webview, string>
}

/** All visible sessions may notice the same question. Only one dialog owns it,
 * even when its original chat leaves Zen or closes altogether. */
export class ProgramQuestions {
  private readonly entries = new Map<string, Entry>()
  constructor(private readonly api: WindowApi | undefined, private readonly host: BridgeHost,
    private readonly context: vscode.ExtensionContext) {}

  mark(html: string): string {
    return typeof this.api?.createModal === 'function' ? html.replace('<html ', '<html data-program-questions ') : html
  }

  listen(view: vscode.Webview): vscode.Disposable {
    const subscription = view.onDidReceiveMessage(message => {
      if (!message?.programQuestion || message.__kaminReplayed || typeof message.ticket !== 'string') return
      const { kind, id, requested } = message.programQuestion
      if ((kind !== 'source' && kind !== 'hooks') || typeof id !== 'string' || !id || id.length > 32768) return
      this.ask(view, message.ticket, { kind, id, requested: requested === true })
    })
    return { dispose: () => {
      subscription.dispose()
      for (const entry of this.entries.values()) entry.waiting.delete(view)
    } }
  }

  private ask(view: vscode.Webview, ticket: string, question: ProgramQuestion): void {
    const key = JSON.stringify([question.kind, question.id])
    const existing = this.entries.get(key)
    if (existing) { existing.waiting.set(view, ticket); return }
    const waiting = new Map([[view, ticket]])
    const finish = (questionEnd: QuestionEnd, left?: number) => {
      this.entries.delete(key)
      for (const [page, id] of waiting) {
        void page.postMessage({ questionEnd, ticket: id, left } satisfies QuestionReply).then(undefined, () => {})
      }
      waiting.clear()
    }
    let modal: Modal | undefined
    try {
      if (!this.api?.createModal) return finish('local')
      const pages = vscode.Uri.joinPath(this.context.extensionUri, PAGES_DIR)
      const source = question.kind === 'source'
      const dialog = this.api.createModal('kbridge.' + question.kind, source ? 'Bring your setup' : 'Review hooks',
        { enableScripts: true, localResourceRoots: [pages] })
      modal = dialog
      this.entries.set(key, { modal, waiting })
      let answer: QuestionEnd | undefined
      let left: number | undefined
      // The extension also covers a failed script before the first show request.
      const timeout = setTimeout(() => dialog.dispose(), 12000)
      const owned: vscode.Disposable[] = []
      dialog.onDidDispose(reason => {
        clearTimeout(timeout)
        for (const stop of owned) stop.dispose()
        finish(answer ?? (reason === 'closed' ? 'dismissed' : 'local'), left)
      })
      owned.push(this.host.attach(dialog.webview, 'customize', { untilReady: true }))
      owned.push(dialog.webview.onDidReceiveMessage(message => {
        switch (message?.programDialog) {
          case 'ready':
            clearTimeout(timeout)
            dialog.show({
              width: 650,
              height: Number.isFinite(message.height) ? Math.ceil(Math.max(160, Math.min(4096, message.height))) : 520,
            })
            break
          case 'saving': dialog.closable = !message.busy; break
          case 'done':
            answer = 'answered'
            if (Number.isSafeInteger(message.left)) left = message.left
            dialog.dispose()
            break
          case 'failed': dialog.dispose(); break
        }
      }))
      const base = dialog.webview.asWebviewUri(pages).toString()
      const html = loadWebviewHtml(this.context.extensionPath, 'customize.html', base)
      dialog.webview.html = html.replace('<html ', '<html data-program-dialog="' + encodeURIComponent(JSON.stringify(question)) + '" ')
    } catch {
      if (modal) modal.dispose()
      else finish('local')
    }
  }

  dispose(): void {
    for (const { modal } of this.entries.values()) modal.dispose()
    this.entries.clear()
  }
}
