// The invokes of the pages: each runs its handler once and gets one answer. A
// page hidden meanwhile refuses the post but still waits for it, so the answer
// is held until the page is shown (INC-2026-0065): a request's reply is not an
// event that a catch-up can make again.
import type * as vscode from 'vscode'
import { ipcMain, type WebContents } from '@kaminide/host-compat'
import { UNSUPPORTED_REQUEST, invokeReply, type HostFrame, type InvokeOutcome } from '@kamin/bridge-contracts/workspace-protocol'
import { DeferredReplies, type InvokeTicket } from './deferred-replies'
import { withHumanWait } from './human-interaction'
import { recordInvokeBoundary } from './incident-diagnostics'
import { InvokeDiagnostics, type SafeInvokeBoundary } from './invoke-diagnostics'

/** The page shows the reason alone: which request it was is told by the error log. */
const logRefusal = (channel: string | undefined, reason: string): void => console.error(`[bridge] ${channel}: ${reason}`)

/** A frame a page sent: an invoke, a send or a note about an invoke. */
export interface InboundMessage {
  kind: 'invoke' | 'send' | 'invoke-diagnostic' | 'invoke-release' | 'invoke-human-wait'
  waiting?: boolean
  id?: number
  generation?: string
  stage?: string
  channel: string
  args?: unknown[]
}

export interface PageInvokesOptions {
  send(view: vscode.Webview, frame: HostFrame): Promise<boolean>
  event: { sender: WebContents }
  /** Answers a call the page may not make; undefined: it may. */
  instead?(view: vscode.Webview, msg: InboundMessage): unknown
  /** The answer a page gets for a handler's result, and what follows that answer. */
  answer(view: vscode.Webview, msg: InboundMessage, result: unknown): { result: unknown; after?: () => void }
  record?: (event: SafeInvokeBoundary) => void
}

export class PageInvokes {
  private readonly diagnostics: InvokeDiagnostics<vscode.Webview>
  private readonly held = new DeferredReplies<vscode.Webview>()
  // A reveal can overtake a negative acknowledgement from the shell.
  // One retry per new reveal, never a timer or a second handler execution.
  private readonly reveals = new WeakMap<vscode.Webview, object>()

  constructor(private readonly options: PageInvokesOptions) {
    this.diagnostics = new InvokeDiagnostics(options.record ?? recordInvokeBoundary)
  }

  attach(view: vscode.Webview): void {
    this.diagnostics.attach(view)
  }

  detach(view: vscode.Webview): void {
    this.diagnostics.detach(view)
    this.held.forget(view)
  }

  setHidden(view: vscode.Webview, hidden: boolean): void {
    this.diagnostics.setHidden(view, hidden)
  }

  /** Sends the answers the page refused while it was hidden, oldest first. One
   *  it still refuses stays held for the next reveal. */
  async flush(view: vscode.Webview): Promise<void> {
    this.reveals.set(view, {})
    for (const ticket of this.held.phases(view)) await this.deliverPhase(view, ticket)
    await this.drain(view)
  }

  /** The page's own notes about its invokes. */
  async note(msg: InboundMessage, view: vscode.Webview): Promise<void> {
    if (msg.kind === 'invoke-human-wait') await this.humanWait(msg, msg.waiting, view)
    else if (msg.kind === 'invoke-release') {
      const late = this.held.request(view, msg.generation, msg.id)
      if (!late) return
      logRefusal(late.channel, 'the page stopped waiting for the answer')
      this.held.release(view, late)
    }
    else {
      if (msg.stage === 'renderer-sent' || msg.stage === 'renderer-ended')
        this.held.observe(view, msg.generation, msg.stage === 'renderer-ended')
      this.diagnostics.renderer(view, msg)
    }
  }

  async run(msg: InboundMessage, args: unknown[], view: vscode.Webview, before?: Promise<void>): Promise<void> {
    const trace = this.diagnostics.begin(view, msg.id, msg.channel, msg.generation)
    const ticket = this.held.reserve(view, msg.generation, msg.id)
    if (!ticket) {
      logRefusal(msg.channel, 'not run: the page has no place for another request')
      await trace.reply(() => this.options.send(view, invokeReply(msg, {
        ok: false, errorCode: 'INVOKE_CAPACITY', error: 'KBridge did not take the request, nothing was done. Try again.' })))
      return
    }
    ticket.channel = msg.channel
    // Reserve in wire order. A later, unrelated invoke can run immediately
    // and advance the document's request id while this chat waits for disk.
    const reply = async (outcome: InvokeOutcome): Promise<void> => {
      if (!this.held.isCurrent(view, ticket)) return
      const frame = invokeReply(msg, outcome)
      const reveal = this.reveals.get(view)
      if (await trace.reply(() => this.options.send(view, frame)) !== 'refused') {
        this.held.release(view, ticket)
        return
      }
      this.held.defer(view, { ticket, frame, flushed: trace.deferred() })
      if (this.reveals.get(view) !== reveal && this.held.isCurrent(view, ticket)) await this.drain(view)
    }
    if (before) {
      try { await before } catch (error) {
        trace.handler('rejected')
        return reply({ ok: false, error: error instanceof Error ? error.message : String(error) })
      }
      if (!this.held.isCurrent(view, ticket)) return
    }
    if (!ipcMain.hasHandler(msg.channel)) {
      trace.handler('unregistered')
      logRefusal(msg.channel, 'this host has no such request')
      await reply({ ok: false, errorCode: 'UNSUPPORTED_CHANNEL', error: UNSUPPORTED_REQUEST })
      return
    }
    try {
      await withHumanWait(waiting => {
        if (!this.held.isCurrent(view, ticket)) return
        void this.humanWait(msg, waiting, view)
          .catch(error => console.error('[BridgeHost] Could not deliver human-wait state', error))
      }, async () => {
        const handled = this.options.instead?.(view, msg) ?? await ipcMain.invokeHandler(msg.channel, this.options.event, ...args)
        trace.handler('resolved')
        const { result, after } = this.options.answer(view, msg, handled)
        await reply({ ok: true, result })
        after?.()
      })
    } catch (err) {
      trace.handler('rejected')
      const code = (err as { code?: unknown } | null | undefined)?.code
      const reason = err instanceof Error ? err.message : String(err)
      logRefusal(msg.channel, reason)
      await reply({ ok: false, error: reason, ...(typeof code === 'string' ? { errorCode: code } : {}) })
    }
  }

  private async humanWait(msg: InboundMessage, waiting: unknown, view: vscode.Webview): Promise<void> {
    const ticket = this.held.request(view, msg.generation, msg.id)
    if (!ticket || typeof waiting !== 'boolean') return
    ticket.deadline?.human(waiting)
    ticket.phase = { kind: 'invoke-human-wait', id: msg.id, generation: msg.generation, waiting }
    await this.deliverPhase(view, ticket)
  }

  private async drain(view: vscode.Webview): Promise<void> {
    const pending = this.held.take(view)
    for (let i = 0; i < pending.length; i++) {
      const { ticket, frame, flushed } = pending[i]
      if (!this.held.isCurrent(view, ticket)) continue
      let accepted = false
      const reveal = this.reveals.get(view)
      try { accepted = await this.options.send(view, frame) } catch { /* view gone: nothing to keep */ }
      flushed(accepted)
      if (!this.held.isCurrent(view, ticket)) continue
      if (accepted) {
        this.held.release(view, ticket)
        continue
      }
      if (this.reveals.get(view) !== reveal) {
        i--
        continue
      }
      // `i` was refused again (hidden once more): keep it and the rest.
      this.held.restore(view, pending.slice(i))
      return
    }
  }

  private async deliverPhase(view: vscode.Webview, ticket: InvokeTicket): Promise<void> {
    if (ticket.deliveringPhase) return ticket.deliveringPhase
    ticket.deliveringPhase = (async () => {
      while (ticket.phase && this.held.isCurrent(view, ticket)) {
        const reveal = this.reveals.get(view)
        const phase = ticket.phase
        let accepted = false
        try { accepted = await this.options.send(view, phase) } catch { /* retain until the next delivery */ }
        if (!accepted && this.reveals.get(view) === reveal) return
        if (accepted && ticket.phase === phase) ticket.phase = undefined
      }
    })()
    try { await ticket.deliveringPhase } finally { ticket.deliveringPhase = undefined }
  }
}
