import * as vscode from 'vscode'
import type { Modal, WindowApi } from 'kaminide'
import type { ProgramQuestion, QuestionReply, QuestionEnd, ReviewVersion } from '@kamin/bridge-contracts/program-question'
import type { BridgeHost } from './bridge-host'
import { loadWebviewHtml, PAGES_DIR } from './webview-html'

interface Entry {
  modal: Modal
  waiting: Set<{ ticket: string; page: vscode.Webview }>
}

/** All visible sessions may notice the same question. Only one dialog owns it,
 * even when its original chat leaves Zen or closes altogether. */
export class ProgramQuestions {
  private readonly listening = new Map<vscode.Webview, Set<string>>()
  private readonly entries = new Map<string, Entry>()
  constructor(private readonly api: WindowApi | undefined, private readonly host: BridgeHost,
    private readonly context: vscode.ExtensionContext) {}

  mark(html: string): string {
    return typeof this.api?.createModal === 'function' ? html.replace('<html ', '<html data-program-questions ') : html
  }

  listen(view: vscode.Webview): vscode.Disposable {
    if (!this.api?.createModal) return { dispose() {} }
    // A reveal can repeat the request while its final answer is still in transit.
    const tickets = new Set<string>()
    this.listening.set(view, tickets)
    const subscription = view.onDidReceiveMessage(message => {
      if (!message?.programQuestion || message.__kaminReplayed || typeof message.ticket !== 'string') return
      const { kind, id, requested } = message.programQuestion
      if ((kind !== 'source' && kind !== 'hooks') || typeof id !== 'string' || !id || id.length > 32768) return
      if (tickets.has(message.ticket)) return
      tickets.add(message.ticket)
      this.ask(view, message.ticket, { kind, id, requested: requested === true })
    })
    return { dispose: () => {
      subscription.dispose()
      this.listening.delete(view)
      for (const { waiting } of this.entries.values()) {
        for (const request of waiting) if (request.page === view) waiting.delete(request)
      }
    } }
  }

  private async reply(page: vscode.Webview, result: QuestionReply): Promise<void> {
    // The page transport orders the reply behind catch-up and reassembles long reviews.
    let delay = 100
    const tickets = this.listening.get(page)
    while (tickets && this.listening.get(page) === tickets) {
      try {
        if (await this.host.sendTo(page, { kind: 'event', channel: 'program:question-end', args: [result] })) {
          tickets.delete(result.ticket)
          return
        }
      } catch { /* retry a refused post */ }
      await new Promise<void>(resolve => setTimeout(resolve, delay).unref())
      delay = Math.min(delay * 2, 5000)
    }
  }

  private ask(view: vscode.Webview, ticket: string, question: ProgramQuestion): void {
    const key = JSON.stringify([question.kind, question.id])
    const existing = this.entries.get(key)
    const request = { ticket, page: view }
    if (existing) { existing.waiting.add(request); return }
    const waiting = new Set([request])
    let review: ReviewVersion | undefined
    let transferring = false
    const finish = (questionEnd: QuestionEnd, left?: number) => {
      this.entries.delete(key)
      if (questionEnd === 'dismissed' && !transferring && (review || question.kind === 'source')) {
        void this.host.deferQuestion(question, review).catch(() =>
          vscode.window.showWarningMessage('Could not postpone the question. You may be asked again.'))
      }
      const revision = review && JSON.stringify([[...review.hooks].sort(), [...review.approved].sort()])
      for (const { ticket, page } of waiting) void this.reply(page, { questionEnd, ticket, left, revision })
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
        try {
          switch (message?.programDialog) {
            case 'review':
              if (!source && Array.isArray(message.review?.hooks) && Array.isArray(message.review.approved)) review = message.review
              break
            case 'working': transferring = !!message.busy; break
            case 'later':
              answer = 'dismissed'
              if (Number.isSafeInteger(message.left)) left = message.left
              dialog.dispose()
              break
            case 'ready':
              dialog.show({
                width: 650,
                height: Number.isFinite(message.height) ? Math.ceil(Math.max(160, Math.min(4096, message.height))) : 520,
              })
              clearTimeout(timeout)
              break
            case 'saving': dialog.closable = !message.busy; break
            case 'done':
              answer = 'answered'
              if (Number.isSafeInteger(message.left)) left = message.left
              dialog.dispose()
              break
            case 'failed': dialog.dispose(); break
          }
        } catch { dialog.dispose() }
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
    this.listening.clear()
  }
}
