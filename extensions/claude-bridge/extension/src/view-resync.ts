// Catching up the revealed views that missed session frames while hidden.
import type * as vscode from 'vscode'
import { catchUp, resyncParts } from '@kamin/bridge-host/catch-up'
import type { BridgeHost } from './bridge-host'

/** At start every view attaches right after the other, each with a gap: they
 *  share one replay. The chat a person has just brought on the screen waits for
 *  nobody: each page of the Zen mode has a chat of its own, and the old picture
 *  stands there meanwhile. */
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

  request(views: readonly vscode.Webview[], shown = false): void {
    const now = shown ? views.filter(view => this.host.isChat(view)) : []
    if (now.length) this.run(now)
    for (const view of views) if (!now.includes(view)) this.views.add(view)
    if (this.timer || !this.views.size) return
    this.timer = setTimeout(() => {
      this.timer = null
      const targets = [...this.views]
      this.views.clear()
      if (targets.length) this.run(targets)
    }, GATHER_MS)
  }

  private run(targets: vscode.Webview[]): void {
    // The tab list (initial connection events may precede view attachment),
    // the last switch, its chat's replay and receipts, and what still waits
    // for an answer. The host judges the frames as one resync per view.
    for (const [chat, views] of this.host.byChat(targets)) {
      const parts = resyncParts(chat ?? this.host.getTabManager().activeSwitch().tabId)
      this.host.runResync(views, (send) => catchUp(this.host, views, parts, send))
    }
  }

  dispose(): void {
    this.views.clear()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }
}
