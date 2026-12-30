// Catching up the revealed views that missed session frames while hidden.
import type * as vscode from 'vscode'
import { catchUp, resyncParts } from '@kamin/bridge-host/catch-up'
import type { BridgeHost } from './bridge-host'

/** At start every view attaches right after the other, each with a gap: they
 *  share one replay. */
const GATHER_MS = 300

/** The tab list, the active switch and its cached JSONL. Per VS Code a hidden
 *  webview view drops postMessage, so a session switch or live entries behind
 *  a collapsed panel are missed; BridgeHost records that gap per view at the
 *  dropped send. Only those views get the catch-up, and nothing switches:
 *  the last switch is repeated with its own sequence number, so views that
 *  saw it ignore nothing new and no connection is touched. The webview dedups
 *  on `_ord`, so a catch-up never duplicates or reorders entries. */
export class ViewResync {
  private timer: ReturnType<typeof setTimeout> | null = null
  private readonly views = new Set<vscode.Webview>()

  constructor(private readonly host: BridgeHost) {}

  request(views: readonly vscode.Webview[]): void {
    for (const view of views) this.views.add(view)
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      const targets = [...this.views]
      this.views.clear()
      if (!targets.length) return
      // The tab list (initial connection events may precede view attachment),
      // the last switch, its chat's replay and receipts, and what still waits
      // for an answer. The host judges the frames as one resync per view.
      for (const [chat, views] of this.host.byChat(targets)) {
        const parts = resyncParts(chat ?? this.host.getTabManager().activeSwitch().tabId)
        this.host.runResync(views, (send) => catchUp(this.host, views, parts, send))
      }
    }, GATHER_MS)
  }

  dispose(): void {
    this.views.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
