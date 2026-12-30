// The webview of a page that belongs to one owner: a panel of the editor or a modal
// of the program. Whoever creates it announces it and says when it is gone.
import { EventEmitter } from "./shared.js"
import type { WebviewPostQueue } from "./webview-post-queue.js"
import type { PanelControls, PersistedPanel, WebviewOptions } from "./webview-types.js"
import { asWebviewUriFor, resolveRoots, WEBVIEW_CSP_SOURCE } from "./webview-uris.js"
import type { WebviewWorkspace } from "./webview-workspace.js"

export interface PageHost {
  posts: WebviewPostQueue
  workspace: WebviewWorkspace
  panels: Map<string, PanelControls>
  panelMeta: Map<string, PersistedPanel>
  panelProviders: Map<string, string>
  panelOwner: Map<string, string>
  persist: () => void
}

export interface PageOwner {
  id: string
  owner: string
  extensionRoot: string | undefined
  options: WebviewOptions
  disposed: () => boolean
  /** Whether a message can reach the page now. */
  receives: () => boolean
}

export function createPage(host: PageHost, page: PageOwner) {
  const { id, owner, extensionRoot } = page
  // The ORDERED wrapper: html and dispose must not overtake queued posts.
  const broadcast = host.posts.broadcastAfterPosts.bind(host.posts)
  const rootsOf = (options: WebviewOptions) => resolveRoots(options.localResourceRoots, extensionRoot, host.workspace.roots())
  let roots = rootsOf(page.options)
  let options: WebviewOptions = { ...page.options, localResourceRoots: roots.uris }
  let html = ""
  let revision = 0
  const received = new EventEmitter<unknown>()
  const webview = {
    get options(): WebviewOptions { return options },
    set options(value: WebviewOptions) {
      if (page.disposed()) return
      const next = rootsOf(value)
      broadcast("kamin:webview:options", { id, owner, localResourceRoots: next.fsPaths })
      options = { ...value }
      roots = next
    },
    get html(): string { return html },
    set html(v: string) {
      if (page.disposed() || (revision > 0 && html === v)) return
      broadcast("kamin:webview:html", { id, owner, document: `${owner}:${String(revision + 1)}`, html: v, localResourceRoots: roots.fsPaths })
      html = v
      revision++
    },
    postMessage: (msg: unknown): Promise<boolean> =>
      page.receives() ? host.posts.enqueue(id, msg, owner, `${owner}:${String(revision)}`) : Promise.resolve(false),
    onDidReceiveMessage: received.event,
    asWebviewUri: asWebviewUriFor(id),
    cspSource: WEBVIEW_CSP_SOURCE,
  }
  return { webview, broadcast, received, roots: () => roots, document: () => `${owner}:${String(revision)}` }
}