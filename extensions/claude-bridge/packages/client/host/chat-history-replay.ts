import type { ChatHistoryStore } from './chat-history-store.js'
import { REPLAY_TAIL_MAX } from '../session/chat-replay-window.js'
import type { SentRecord } from '../session/sent-record.js'
import type { JsonlStatus } from '../session/transcript-model.js'
import { MAX_ENTRIES_PER_IPC } from './jsonl-batcher.js'
import { LiveStreamCache } from './live-stream-cache.js'
import { pageEventSender, type PageEventSender } from '@kamin/bridge-contracts/page-events'
const REPLAY_FRAME_ENTRIES = 150

/** What a view needs to show the chat at once. */
export interface ViewSnapshot {
  entries: SentRecord[]
  streams: ReturnType<LiveStreamCache['snapshot']>
  status: JsonlStatus
  subagents: { agentName: string; agentId: string; entries: SentRecord[] }[]
  boundaries: { boundaries: { ts: string }[]; counts: number[] } | null
}

export function getViewSnapshot(this: ChatHistoryStore, maxRecords = 200): ViewSnapshot {
  const count = Math.max(1, Math.min(REPLAY_TAIL_MAX, maxRecords))
  const streams = this.streams.snapshot()
  return {
    entries: this.getChatEntries(count),
    streams,
    subagents: [...this.cachedSubagentEntries].map(([key, slot]) => ({
      ...slot,
      agentId: slot.agentId ?? key,
      entries: slot.entries.slice(-count),
    })),
    boundaries: this.lastSegmentIndex,
    status: this.cachedJsonlStatus ?? {
      status: 'watching',
      replayComplete: this.state.status !== 'authenticated' || this.emptyBeforeFirstTurn(streams.length),
    },
  }
}

export function replayJsonlToRenderer(this: ChatHistoryStore, opts: { mirrorPainted?: boolean; to?: PageEventSender } = {}): void {
  // `to`: one view catching up after it was hidden (BridgeHost.catchUp);
  // without it the replay goes to every view.
  const send = opts.to ?? pageEventSender(this.window.webContents)
  this.host.replayHandoff()
  // Flush any in-flight IPC batches FIRST. Otherwise the renderer sees the
  // stale cache first and a 50ms-later batch with overlapping entries
  // second, which confuses dedup + scroll-pinning.
  this.batcher.flushMain()
  this.batcher.flushSubagent()
  const replayStreams = () => {
    for (const entry of this.streams.snapshot()) send('streaming-entry', this.tabId, entry)
  }

  if (!this.cachedJsonlStatus && this.cachedJsonlEntries.length === 0) {
    if (!this.conversationId && (this.state.status !== 'authenticated' ||
      this.emptyBeforeFirstTurn(this.streams.snapshot().length))) {
      send('jsonl-status', this.tabId, { status: 'watching', replayComplete: true })
    } else if (this.conversationId && this.state.status === 'disconnected' && !opts.mirrorPainted) {
      // The history exists, but only on the server, and this tab is offline
      // on purpose (a restored chat connects when the user acts). Nothing will
      // arrive by itself, so say so: the viewer shows that state with the act
      // that loads it, instead of timing out into a Retry that cannot work.
      // Not a completion: the real replay still comes when the tab connects,
      // and a completion here would let its history read as live.
      send('jsonl-status', this.tabId, { status: 'offline', historyOffline: true })
    }
    // A first turn can stream before any history. Keep Agents intact by
    // replaying only live frames, without a synthetic completion.
    if (this.state.status === 'authenticated') replayStreams()
    return
  }

  // Reset the renderer's live flag so it re-enters replay mode. Without
  // this, a tab that previously saw `replayComplete` would treat the
  // cached historical entries below as live, resurrecting dead agents/teams
  // in the sidebar. The cached replayComplete is re-sent at the end, so
  // the renderer transitions back to live after all replay entries are
  // parsed.
  send('jsonl-status', this.tabId, {
    status: 'watching',
    replayComplete: false,
  })

  // Everything after the entries must run as the drain's CONTINUATION, not on
  // the next line: the transcript now leaves in bounded, yielding chunks, so a
  // trailing send issued here would overtake the chunks still in flight and
  // the renderer would see `replayComplete` before the history it completes.
  const tail = (): void => {
    for (const [cacheKey, slot] of this.cachedSubagentEntries) {
      for (let i = 0; i < slot.entries.length; i += MAX_ENTRIES_PER_IPC) {
        send(
          'jsonl-subagent-entries',
          this.tabId,
          slot.agentName,
          slot.entries.slice(i, i + MAX_ENTRIES_PER_IPC),
          slot.agentId ?? cacheKey,
        )
      }
    }
    // Replay actual cached status LAST so replayComplete transition happens
    // after all historical entries have been processed.
    if (this.cachedJsonlStatus) {
      send('jsonl-status', this.tabId, this.cachedJsonlStatus)
    } else if (this.state.status !== 'authenticated') {
      // Warm-prefill без единого серверного replayComplete (аудит #70 C12):
      // кэша статуса нет, и рендерер застревал в replay-mode (флаг live
      // сброшен выше и никем не возвращался). Зеркало показано целиком —
      // закрываем реплей синтетически; активация таба прогонит настоящий
      // цикл false→true заново. У АУТЕНТИФИЦИРОВАННОГО соединения статуса
      // может не быть лишь при реплее В ПОЛЁТЕ — там закрывать нельзя
      // (исторические записи прочитались бы как live).
      send('jsonl-status', this.tabId, {
        status: 'watching',
        replayComplete: true,
      })
    }
    // Live frames follow the history so canonical rows win on matching ids.
    replayStreams()
  }

  // Live views and fresh snapshots use the same file-ordered window.
  // Keep the 150-row frame cap here too. A single replay once sent
  // 46 MB through IPC and stalled the renderer during JSON parsing.
  const toReplay = this.getChatEntries(REPLAY_TAIL_MAX)
  if (opts.to) {
    // The catch-up sink paces its own frames; the live batch is not involved.
    for (let at = 0; at < toReplay.length; at += REPLAY_FRAME_ENTRIES) send('jsonl-entries', this.tabId, toReplay.slice(at, at + REPLAY_FRAME_ENTRIES))
    tail()
  } else if (toReplay.length > 0) this.batcher.drainMainThen(toReplay, tail)
  else tail()
}
