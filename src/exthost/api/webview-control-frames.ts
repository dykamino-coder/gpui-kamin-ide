// Shell control frames a page's transport sends besides the page's own
// messages: a replay from before a restart, a new or closing page, a delivery
// acknowledgement and a transport failure. Each is answered here; anything
// else is the page's own message for its extension.
import { ViewOwnerKey } from "./webview-key.js"
import type { WebviewPostQueue } from "./webview-post-queue.js"
import { transportLog } from "./webview-transport-log.js"
import type { PanelControls } from "./webview-types.js"

export interface ControlFrameContext {
  panels: Map<string, PanelControls>
  activeViews: Map<string, string>
  posts: WebviewPostQueue
  /** Extensions whose pages' frames are replayed after a restart. */
  replayExtensions: Set<string>
  /** Pages that sent a closing notice, by owner: the document that closed and
   *  the state the shell had given it. */
  closed: Map<string, ClosedPage>
}

export interface ClosedPage { document: string; active: boolean; visible: boolean }

/** The extension that owns a view or editor page, from its owner key. */
function ownerExtension(owner: string | undefined): string {
  if (!owner) return ""
  const view = ViewOwnerKey.parse(owner)
  if (view) return view.extensionId
  try {
    const editor: unknown = JSON.parse(owner)
    return Array.isArray(editor) && editor[0] === "editor" && typeof editor[1] === "string" ? editor[1] : ""
  } catch { return "" }
}

function flag(msg: unknown, name: string): boolean {
  return !!msg && typeof msg === "object" && name in msg && (msg as Record<string, unknown>)[name] === true
}

/** The live page (editor or view) of `owner` behind the renderer id `id`. */
function currentPage(ctx: ControlFrameContext, id: string, owner: string): PanelControls | undefined {
  const editor = ctx.panels.get(id)
  return editor?.owner === owner ? editor : ctx.activeViews.get(id) === owner ? ctx.panels.get(owner) : undefined
}

/** The answer to a control frame; undefined when `msg` is the page's own
 *  message and goes on to its extension. */
export function deliverControlFrame(ctx: ControlFrameContext, id: string, msg: unknown, owner?: string): boolean | undefined {
  // Answered either way: the shell replays a frame once and forgets it.
  if (flag(msg, "__kaminReplayed") && !ctx.replayExtensions.has(ownerExtension(owner))) return true
  if (flag(msg, "__kaminLoaded")) {
    const loaded = msg as { document?: unknown; epoch?: unknown }
    if (!owner || typeof loaded.document !== "string" || typeof loaded.epoch !== "number" ||
        !Number.isSafeInteger(loaded.epoch) || loaded.epoch <= 0 ||
        currentPage(ctx, id, owner)?.document?.() !== loaded.document) return false
    if (ctx.posts.loadDocument(owner, loaded.document, loaded.epoch)) reviveSpeakingPage(ctx, id, owner)
    return true
  }
  if (flag(msg, "__kaminClosing")) {
    const closing = msg as { document?: unknown }
    if (!owner || typeof closing.document !== "string") return false
    const current = currentPage(ctx, id, owner)
    if (current?.document?.() !== closing.document) return false
    // The page goes: nothing more is posted to it, and its extension sees it hidden
    // now rather than through refused deliveries. What the shell had shown is
    // kept: the shell may reopen the same document (a reload with unchanged
    // HTML), and it does not say again that the view is visible.
    // A second notice for the same document (the shell recreated the page
    // again before it spoke) keeps what the shell had shown: the first notice
    // already hid the view, and the shell does not say again that it is visible,
    // so recording that hidden state left the revived view hidden for good.
    const kept = ctx.closed.get(owner)
    const shown = kept?.document === closing.document
      ? { active: kept.active, visible: kept.visible }
      : current.viewState?.() ?? { active: false, visible: false }
    ctx.closed.set(owner, { document: closing.document, ...shown })
    transportLog.warn("[webview] page closing", JSON.stringify({ view: id, document: closing.document, ...shown }))
    ctx.posts.failDocument(owner, closing.document, "page closing")
    current.setViewState(false, false)
    return true
  }
  if (flag(msg, "__kaminAck")) {
    const ack = msg as { owner: string; document: string; sequence: number; accepted: unknown }
    if (owner !== ack.owner || typeof ack.document !== "string" || !Number.isSafeInteger(ack.sequence)) return false
    ctx.posts.acknowledge(id, ack, ack.accepted === true)
    return true
  }
  if (flag(msg, "__kaminTransportFailed")) {
    const failure = msg as { document?: unknown; epoch?: number }
    if (!owner || typeof failure.document !== "string") return false
    // Failure is a document-scoped control, never an early user message.
    // Validate before mutating the queue: a late old notice must neither
    // fail the replacement nor clear its already terminal failure marker.
    if (currentPage(ctx, id, owner)?.document?.() !== failure.document) return false
    if (failure.epoch !== undefined && (!Number.isSafeInteger(failure.epoch) || failure.epoch <= 0)) return false
    if (!ctx.posts.acceptsFailure(owner, failure.document, failure.epoch)) return false
    if (!ctx.posts.failDocument(owner, failure.document, "transport failed", failure.epoch)) return true
  }
  return undefined
}

/** The message a page's frame carries for its extension; it proves that the
 *  page is loaded. One the shell took from a page that has gone since is the
 *  person's too, but it proves nothing. */
export function ownMessage(ctx: ControlFrameContext, id: string, msg: unknown, owner?: string): unknown {
  if (flag(msg, "__kaminLeft")) return (msg as { msg?: unknown }).msg
  reviveSpeakingPage(ctx, id, owner)
  return msg
}

/** A page's own message proves the page is loaded. If its document had sent a
 *  closing notice, the shell reopened that same document: posts to it are
 *  deliverable again and it is as visible as the shell last said. Without this
 *  the page asked and was never answered (every reply refused as "hidden"). */
function reviveSpeakingPage(ctx: ControlFrameContext, id: string, owner?: string): void {
  const key = owner ?? ctx.activeViews.get(id) ?? ctx.panels.get(id)?.owner
  if (!key) return
  const closed = ctx.closed.get(key)
  if (!closed) return
  const current = currentPage(ctx, id, key)
  if (current?.document?.() !== closed.document) return
  ctx.closed.delete(key)
  transportLog.warn("[webview] page revived", JSON.stringify({ view: id, document: closed.document, active: closed.active, visible: closed.visible }))
  ctx.posts.revive(key, closed.document)
  current.setViewState(closed.active, closed.visible)
}
