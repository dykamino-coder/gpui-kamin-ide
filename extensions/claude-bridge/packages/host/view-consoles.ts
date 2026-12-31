import type { Webview } from 'vscode'
import { pageEventFrame } from '@kamin/bridge-contracts/page-events'
import type { ViewTransport } from './view-transport'

/** Flow control ends on the first refused delivery. A reader, however, can
 * still be looking at a slow page until the host gives up on its catch-up. */
export class ViewConsoles {
  private readonly refusing = new WeakSet<Webview>()
  private readonly reported = new WeakSet<Webview>()
  private readonly missed = new WeakSet<Webview>()

  constructor(
    private readonly transport: ViewTransport,
    private readonly available: (view: Webview) => boolean,
    private readonly forget: (view: Webview, gone: boolean) => void,
  ) {}

  takesOutput(view: Webview): boolean {
    return this.available(view) && !this.refusing.has(view)
  }

  accepts(view: Webview, visible: unknown): boolean {
    if (visible !== true) return true
    // The page may already see its reveal while the host still calls it hidden.
    this.reported.add(view)
    return this.available(view)
  }

  delivered(view: Webview, accepted: boolean): void {
    if (accepted) {
      this.refusing.delete(view)
      if (this.missed.delete(view)) this.check(view)
    } else {
      this.refusing.add(view)
      this.forget(view, false)
    }
  }

  visibility(view: Webview, visible: boolean, revealing: boolean): void {
    if (!visible) this.gone(view)
    else if (revealing) {
      this.refusing.delete(view)
      this.check(view)
    }
  }

  gone(view: Webview): void {
    this.refusing.delete(view)
    this.forget(view, true)
  }

  /** Never restore a stored vote. A surviving page can name its current chat
   * once both sides have seen the reveal or the end of startup. */
  check(view: Webview): void {
    if (!this.reported.has(view) || !this.available(view)) return
    this.missed.delete(view)
    this.transport.stream(view, pageEventFrame('bridge:console-check'), accepted => {
      // A refused check waits for other traffic to prove the page reachable.
      if (!accepted) this.missed.add(view)
    })
  }
}
