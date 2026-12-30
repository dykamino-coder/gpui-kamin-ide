// BR-05: after an extension-host respawn the renderer's view iframes live on and
// keep sending, but a view only exists in the new host once it is resolved
// again. Messages for a view that is not resolved yet wait here and are handed
// over in order right after its provider runs, instead of being dropped.

import type { EventSignature } from "./shared.js"

// A provider may await the page's first message inside resolveWebviewView.
// Once it has subscribed we can hand over queued frames without waiting for
// that promise. A synchronous throw still rolls the attempt back first.
export function whenListening(event: EventSignature<unknown>, ready: () => void): EventSignature<unknown> {
  let first = true
  return (...args) => {
    const subscription = event(...args)
    if (first) { first = false; queueMicrotask(ready) }
    return subscription
  }
}

/** Panels exist from creation on, so an unknown panel id is a dead one. */
const PANEL_ID = /^webview-\d+$/
const MAX_VIEWS = 16
const MAX_MESSAGES_PER_VIEW = 256

export interface Receipt { delivered?: Promise<boolean> }
interface Frame { msg: unknown; answer?: (ok: boolean) => void; retry?: (error: Error) => void }
export class EarlyViewMessages {
  private readonly byView = new Map<string, Frame[]>()

  clear(matches: (id: string) => boolean = () => true): void {
    for (const id of this.byView.keys()) if (matches(id)) this.discard(id)
  }

  discard(id: string): void {
    for (const frame of this.take(id)) frame.retry?.(new Error("View closed before delivery"))
  }

  /** Admission is explicit: an accepted message is never displaced by a later one. */
  keep(id: string, msg: unknown, receipt?: Receipt): boolean {
    if (PANEL_ID.test(id)) return false
    const frame: Frame = { msg }
    const queue = this.byView.get(id)
    if (queue) {
      if (queue.length >= MAX_MESSAGES_PER_VIEW) return false
      queue.push(frame)
    } else if (this.byView.size < MAX_VIEWS) {
      this.byView.set(id, [frame])
    } else return false
    // The shell retires even a refused frame. An interrupted delivery must
    // instead leave it unanswered for replay.
    if (receipt) receipt.delivered = new Promise((resolve, reject) => { frame.answer = resolve; frame.retry = reject })
    return true
  }

  /** Remove and return the messages kept for a view, oldest first. */
  deliver(id: string, current: () => boolean, fire: (msg: unknown) => void): void {
    for (const frame of this.take(id)) {
      if (!current()) { frame.retry?.(new Error("View replaced during delivery")); continue }
      fire(frame.msg)
      frame.answer?.(true)
    }
  }

  private take(id: string): Frame[] {
    const queue = this.byView.get(id) ?? []
    this.byView.delete(id)
    return queue
  }
}

// Pause only this owner's batch during cold restore. A rejected promise ends
// the answered prefix in exactly the same way as a synchronous delivery error.
export function deliverBatch(messages: readonly unknown[], send: (msg: unknown) => boolean | Promise<boolean>): boolean[] | Promise<boolean[]> {
  const answers: boolean[] = []
  const next = (): boolean[] | Promise<boolean[]> => {
    try {
      while (answers.length < messages.length) {
        const result = send(messages[answers.length])
        if (result instanceof Promise) return result.then(ok => { answers.push(ok); return next() }, () => answers)
        answers.push(result)
      }
    } catch (error) { console.error("[webview] delivery of a queued frame failed", error) }
    return answers
  }
  return next()
}
