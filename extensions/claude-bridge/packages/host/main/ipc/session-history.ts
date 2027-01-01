import type { HistoryRange } from '@kamin/bridge-contracts/history-range'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'
import { ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from '@kaminide/host-compat'
import type { SessionsIpcContext } from './sessions'

/** The transcript a page asks for: its replay, older pages and compact segments. */
export function registerSessionHistoryIpc(ctx: Pick<SessionsIpcContext, 'getTabManager' | 'getMainWindow'>): void {
  const tm = ctx.getTabManager
  // ─── JSONL Replay (after renderer reload) ────────────────
  // A `tabId` targets ONE session. The renderer drops background tabs' entries
  // to keep the shared WebView2 renderer under its memory ceiling and refills
  // the tab it activates — replaying every open session for that would re-push
  // the very transcripts eviction just freed. No tabId = the reload case, where
  // the renderer really did lose everything.
  ipcMain.on('jsonl:request-replay', (event: unknown, tabId?: string) => {
    const mgr = tm()
    if (!mgr) return
    // The replay goes to the view that asked (BridgeHost names it `to`), not to
    // every view: each page asks on load, and a broadcast answer sent every
    // transcript to every panel once per asking page.
    const { to, replay } = (event ?? {}) as {
      to?: (channel: string, ...args: unknown[]) => void
      replay?: (tabId: string, mirrorPainted: boolean) => void
    }
    const ids = typeof tabId === 'string' && tabId ? [tabId] : mgr.listTabs().map((t) => t.id)
    for (const id of ids) {
      const conn = mgr.getConnection(id)
      if (!conn) {
        // The webview asked for a tab this run does not have (a stale id from a
        // previous app run, or a tab torn down mid-request). Silence here left
        // the chat's load-cover spinning forever — answer with an explicit
        // "nothing will come" so the viewer settles into the empty state.
        const status = { status: 'watching' as const, replayComplete: true, unknownTab: true }
        if (to) { to('jsonl-status', id, status); continue }
        const win = ctx.getMainWindow()
        if (win && !win.isDestroyed()) {
          emitPageEvent(win.webContents, 'jsonl-status', id, status)
        }
        continue
      }
      // The usage chip (limits, context) arrives only when the CLI's status
      // line changes; a reloaded page gets the last one back with the replay.
      conn.resendUsage(to)
      // Paint from the local copy FIRST — it is a disk read, not a download —
      // then let the in-memory replay land on top. The renderer dedups on uuid,
      // so the overlap is free; what the user gets is a chat that is already
      // there instead of a spinner. An empty or untrusted mirror simply serves
      // nothing and the path below is unchanged.
      // A row of the running turn can reach the page before any of this.
      const answered = () => to?.('jsonl-status', id, { status: 'watching', answered: true })
      const rest = (mirrorPainted: boolean) => {
        if (mirrorPainted) answered()
        if (replay) replay(id, mirrorPainted)
        else conn.replayJsonlToRenderer({ mirrorPainted })
        if (!mirrorPainted) answered()
      }
      void conn.replayFromMirror(undefined, to).then((painted) => rest(painted > 0), () => rest(false))
    }
  })

  // ─── JSONL older-page (scroll-up for the windowed store) ───────────────
  // The webview holds only a recent window; when the reader scrolls to the top
  // it asks for the page just before its oldest held byte offset. The range belongs to
  // the requesting view. Results arrive on `jsonl:older-page`.
  ipcMain.on('jsonl:load-older', (_event: IpcMainEvent, tabId: string, beforePos: number, count: number, range?: HistoryRange) => {
    if (range && (typeof range.fromTs !== 'string' || typeof range.toTs !== 'string')) return
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadOlderPage(beforePos, count, range)
  })

  // Full compact-boundary index (all segments, from the disk mirror), delivered
  // on `jsonl:boundaries-result`.
  ipcMain.on('jsonl:boundaries', (_event: IpcMainEvent, tabId: string) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadBoundaries()
  })

  // Load one archived compact segment by timestamp range, delivered on
  // `jsonl:segment-page`; the renderer replaces its window with it.
  ipcMain.on('jsonl:load-segment', (_event: IpcMainEvent, tabId: string, fromTs: string, toTs: string) => {
    const conn = tm()?.getConnection(tabId)
    if (conn) void conn.loadSegment(fromTs, toTs)
  })

  ipcMain.on('jsonl:subagent-select', (_event: IpcMainEvent, tabId: string, agentId: string | null) => {
    tm()?.getConnection(tabId)?.selectSubagent(agentId)
  })

  // The uses of a tool, shown inside the Tools panel. The panel's store keeps
  // only plans and todos; the full records are in the host's cache.
  ipcMain.handle('toolusage:entries', (_event: IpcMainInvokeEvent, tabId: string, toolName: string) => {
    const conn = tm()?.getConnection(tabId)
    return conn && typeof toolName === 'string' ? conn.toolUsageHistory(toolName) : []
  })
}
