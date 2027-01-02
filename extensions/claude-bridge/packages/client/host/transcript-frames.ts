// Transcript frames of a tab: entries, status, pages, agents, downloads and live streams.
import { historyPage, historyStatus } from '../session/history.js'
import type { SentRecord } from '../session/sent-record.js'
import type { ReadyHandlerCtx, ServerFrame } from './server-frame-types.js'
import { emitPageEvent } from '@kamin/bridge-contracts/page-events'

/** Handles a transcript or live-stream frame; false when the frame is not one. */
export function transcriptFrame(msg: ServerFrame, ctx: ReadyHandlerCtx): boolean {
  switch (msg.type) {
    case 'streaming:entry': {
      // Live MITM-proxy assistant entry. Forward immediately to renderer
      // (no batching — latency matters for word-by-word render). Renderer
      // dedups by message.id.
      const entry = msg.entry
      if (entry) {
        // Background (warm-pool) tab: nobody renders its live stream — keep the
        // pipe free (the cached stub still replays on activation).
        const muted = !!ctx.isRendererMuted?.()
        ctx.streams?.set(entry, muted)
        if (!muted) emitPageEvent(ctx.window.webContents, 'streaming-entry', ctx.tabId, entry)
      }
      break
    }

    case 'streaming:delta': {
      // Incremental text/thinking append between boundary snapshots (new stream
      // protocol). Forward immediately — same latency rationale as entry.
      const d = msg
      // The client owns the live turn even with no renderer (or a muted tab).
      const muted = !!ctx.isRendererMuted?.()
      ctx.streams?.append(d, muted)
      if (muted) break
      emitPageEvent(ctx.window.webContents, 'streaming-delta', ctx.tabId, {
        ...(d.offset !== undefined ? { offset: d.offset } : {}),
        msgId: d.msgId, blockIdx: d.blockIdx, appendText: d.appendText, kind: d.kind,
      })
      break
    }

    case 'streaming:status': {
      emitPageEvent(ctx.window.webContents, 'streaming-status', ctx.tabId, 'reconnect' in msg
        ? { reconnect: msg.reconnect }
        : { code: msg.code, retryAfterMs: msg.retryAfterMs })
      break
    }

    case 'jsonl:display': {
      // Screen only. Never append this to the journal, replay cache or the live model stream.
      const { messageId, displayContent } = msg as { messageId?: unknown; displayContent?: unknown }
      if (typeof messageId === 'string' && messageId && typeof displayContent === 'string' && !ctx.isRendererMuted?.())
        emitPageEvent(ctx.window.webContents, 'jsonl-display', ctx.tabId, messageId, displayContent)
      break
    }

    case 'jsonl:entries': {
      const entries = msg.entries as SentRecord[]
      // Cached for a renderer reload, within the limits of chat-history-memory.ts.
      ctx.pushJsonlCache(entries, msg.replay === true)
      const copyEnd = msg.replay === true ? ctx.copyEnd?.() : undefined
      if (copyEnd !== undefined) emitPageEvent(ctx.window.webContents, 'jsonl-status', ctx.tabId, { status: 'watching', copyEnd })
      ctx.streams?.reconcile(entries)
      ctx.batcher.queueMain(entries, msg.replay === true)
      if (ctx.isRendererMuted?.()) ctx.withheldRows?.(entries)
      if (msg.replay !== true) ctx.noteLiveRows?.(entries)
      break
    }

    case 'jsonl:status': {
      // What the frame says about the replay, read by the client library (it
      // knows how older servers announce a replay start).
      const history = historyStatus(msg)
      const replayComplete = history.replayComplete
      const statusData = {
        status: msg.status,
        filePath: msg.filePath,
        error: msg.error,
        compacted: msg.compacted,
        ...(replayComplete === undefined ? {} : { replayComplete }),
        // Live byte-progress of the historical replay → the renderer's "loading
        // history … N%". Transient like `compacted`: NOT cached below, or a
        // renderer reload would replay a frozen bar at whatever % it last saw.
        replayProgress: msg.replayProgress,
      }
      // The transcript's identity, handed over at replay-complete. It is what
      // lets a local mirror prove, on the next launch, that its copy is still a
      // prefix of the server's file rather than of one that has been rewritten.
      if (history.fileHead) ctx.noteTranscriptFingerprint(history.fileHead)
      // The idle tracker stays quiet until the replay ends: a fixed time is
      // too short for a large session, and an old status would say "finished".
      if (statusData.replayComplete) ctx.noteReplayComplete()
      // On compaction, clear cached entries (new JSONL file). Also drop any
      // in-flight batch — those entries belong to the pre-compact file. The
      // mirror goes too: a compacted file is a DIFFERENT file, and extending
      // the old copy would splice the new conversation onto the old one.
      if (statusData.compacted) {
        ctx.clearJsonlCache()
        ctx.resetTranscriptMirror()
        ctx.setSegmentIndex(null) // stale: the compacted file is a new conversation
      }
      // The authoritative compact-segment index, built server-side from the full
      // transcript and delivered with replayComplete. Cache it (for an on-demand
      // re-request) and push it straight to the strip on its own channel — the
      // client no longer computes this from its bounded local mirror.
      const segmentIndex = history.segmentIndex
      if (segmentIndex) {
        ctx.setSegmentIndex(segmentIndex)
        emitPageEvent(ctx.window.webContents, 'jsonl:boundaries-result', ctx.tabId, segmentIndex)
      }
      // Flush pending batched entries BEFORE forwarding a transition-
      // marking status — otherwise `replayComplete` arrives in the renderer
      // ahead of the straggling replay entries batched behind the timer,
      // and the renderer treats those historical entries as live.
      if (statusData.replayComplete && !statusData.compacted) {
        ctx.batcher.flushMain()
        ctx.batcher.flushSubagent()
      }
      // NEVER cache `compacted`. It is a one-shot EVENT — "the CLI just switched
      // to a new transcript file, drop what you have" — not a state to replay.
      // Cached, it became a self-sustaining wipe loop: replayJsonlToRenderer
      // sends entries and then re-emits this status LAST, so the webview wiped
      // the store the replay had just filled; the 2.5s watchdog saw an empty
      // store and asked for another replay; repeat forever. That is the reported
      // "switch to another session, come back, and everything's cleared".
      // It never self-healed because the only recovery the webview has is the
      // very call that re-triggers the wipe — and the flag never cleared on its
      // own, since a replay that aborts (reap / reattach / next switchToFile)
      // returns without ever sending the `replayComplete` that would replace it.
      const { compacted: _oneShot, replayProgress: _transient, ...cacheableStatus } = statusData
      // A reveal replays this cached lifecycle state after the cached rows.
      // Replacing it with index/progress metadata would strand the new renderer
      // without the completion (or reset a replay still being assembled). A server
      // that only looks for the transcript, as after a reconnection, says nothing
      // of its end either: kept, it held an empty chat behind the loading cover.
      const looking = statusData.status === 'watching' || statusData.status === 'searching'
      if (!looking || replayComplete !== undefined) {
        ctx.setCachedJsonlStatus(cacheableStatus)
      }
      const copyEnd = replayComplete && !statusData.compacted ? ctx.copyEnd?.() : undefined
      const announce = () => emitPageEvent(ctx.window.webContents, 'jsonl-status', ctx.tabId, {
        ...statusData,
        ...(replayComplete && ctx.historyId && { historyId: ctx.historyId() }),
        ...(copyEnd !== undefined && { copyEnd }),
      })
      if (statusData.compacted) ctx.batcher.replaceMain(announce)
      else announce()
      break
    }

    case 'jsonl:segment-response': {
      // An older page extends the window upward; an archived segment goes to the
      // renderer's "view an old conversation" channel (@kamin/bridge-client).
      const answer = historyPage(msg)
      ctx.historyAnswered?.(msg)
      // A malformed page reaches no view; the view's request expires as a lost one does.
      if (answer.kind === 'invalid') console.warn(`[Bridge] ${answer.page.reason}`)
      else if (answer.kind === 'older') emitPageEvent(ctx.window.webContents, 'jsonl:older-page', ctx.tabId, answer.page)
      else emitPageEvent(ctx.window.webContents, 'jsonl:segment-page', ctx.tabId, answer.page)
      break
    }

    case 'jsonl:subagent-entries': {
      const { agentName, agentId } = msg
      const subEntries = msg.entries as SentRecord[]
      // One revision per WS frame. IPC may split or coalesce frames and
      // snapshots may slice off the first record, so retain it on each row.
      const revision = subEntries[0]?._agentRev
      if (typeof revision === 'string') {
        for (let i = 1; i < subEntries.length; i++) subEntries[i]!._agentRev = revision
      }
      // Cache subagent entries by agentId (unique per file) to avoid
      // collisions when multiple agents have the same name (e.g. two bobs
      // in different teams).
      const cacheKey = agentId || agentName
      ctx.pushSubagentCache(cacheKey, agentName, agentId, subEntries)
      ctx.batcher.queueSubagent(cacheKey, agentName, agentId, subEntries)
      break
    }

    case 'jsonl:download-response':
      ctx.resolveDownload(msg)
      break

    // Chunked transfer for a big transcript. One 36MB frame meant one huge
    // stringify on the server and one huge parse here, with nothing to report
    // in between — the UI could only spin. Chunks make the progress real.
    case 'jsonl:download-begin':
      ctx.beginDownload(msg)
      break

    case 'jsonl:download-chunk':
      ctx.appendDownloadChunk(msg)
      break

    case 'jsonl:download-end':
      ctx.endDownload(msg)
      break

    default:
      return false
  }
  return true
}
