import type { ChatHistoryStore } from './chat-history-store.js'
import { indexedOpening } from './indexed-opening.js'
import { openingHistory } from './opening-history.js'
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
  status: JsonlStatus & { historyId?: string }
  subagents: { agentName: string; agentId: string; entries: SentRecord[] }[]
  boundaries: { boundaries: { ts: string }[]; counts: number[] } | null
}

/** What the host itself knows of a history it holds no row and no state of. Only
 *  a chat without a conversation is empty; the history of any other is on the
 *  server, and its end is the server's to say. Undefined: it is on its way. */
function unreadHistory(store: ChatHistoryStore, streams: number): JsonlStatus | undefined {
  const { status } = store.state
  if (!store.conversationId)
    return status !== 'authenticated' || store.emptyBeforeFirstTurn(streams) ? { status: 'watching', replayComplete: true } : undefined
  // This tab is offline on purpose (a restored chat connects when the user acts).
  // Nothing will arrive by itself, so say so: the viewer shows that state with the
  // act that loads it, instead of timing out into a Retry that cannot work.
  // Not a completion: the real replay still comes when the tab connects,
  // and a completion here would let its history read as live.
  return status === 'disconnected' ? { status: 'offline', historyOffline: true } : undefined
}

/** For a status that ends a replay: what is shown may not be the whole chat. */
function partialNote(store: ChatHistoryStore): Pick<JsonlStatus, 'historyPartial'> {
  const partial = store.host.partial?.()
  return partial ? { historyPartial: partial } : {}
}

export function getViewSnapshot(this: ChatHistoryStore, maxRecords = 200): ViewSnapshot {
  const count = Math.max(1, Math.min(REPLAY_TAIL_MAX, maxRecords))
  const streams = this.streams.snapshot()
  // Rows without a state are of a connection that is gone: they are shown in full.
  const unsaid = this.cachedJsonlEntries.length
    ? { status: 'watching' as const, replayComplete: this.state.status !== 'authenticated' }
    : unreadHistory(this, streams.length) ?? { status: 'watching' as const, replayComplete: false }
  return {
    entries: this.getChatEntries(count),
    streams,
    subagents: [...this.cachedSubagentEntries].map(([key, slot]) => ({
      ...slot,
      agentId: slot.agentId ?? key,
      entries: slot.entries.slice(-count),
    })),
    boundaries: this.lastSegmentIndex,
    status: { ...(this.cachedJsonlStatus ?? unsaid), historyId: this.historyId, ...partialNote(this) },
  }
}

export function replayJsonlToRenderer(this: ChatHistoryStore, opts: { opening?: boolean; mirrorPainted?: boolean; to?: PageEventSender } = {}): void {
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
    const known = unreadHistory(this, this.streams.snapshot().length)
    const note = partialNote(this)
    if (known && (!known.historyOffline || !opts.mirrorPainted || note.historyPartial)) send('jsonl-status', this.tabId, { ...known, ...note })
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
  const held = this.getChatEntries(REPLAY_TAIL_MAX)
  const opening = opts.opening && opts.to && !opts.mirrorPainted && this.cachedJsonlStatus?.replayComplete
  const index = this.lastSegmentIndex
  const indexed = opening && this.lastCost && index ? indexedOpening(held, index) : undefined
  const toReplay = indexed?.recent ?? (opening && !this.cachedSubagentEntries.size && !index?.boundaries.length
    ? openingHistory(held) : held)
  send('jsonl-status', this.tabId, {
    ...(opening ? { opening: true } : {}),
    ...(indexed?.agents.length && { earlierAgents: indexed.agents }),
    status: 'watching',
    replayComplete: false,
  })

  // Start resets the page's tool counts. Supply the index after that reset.
  if (indexed && index) send('jsonl:boundaries-result', this.tabId, index)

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
      send('jsonl-status', this.tabId, {
        ...this.cachedJsonlStatus, historyId: this.historyId, ...partialNote(this),
        ...(indexed && { earlierPrompts: indexed.prompts }),
        ...(!indexed && toReplay !== held && { noUsageBefore: toReplay[0]!._pos }),
      })
    } else if (this.state.status !== 'authenticated') {
      // The page was filled from the mirror and the server has sent no
      // replayComplete: there is no kept status, the live flag was reset above,
      // and the page would stay in replay mode. The mirror is shown in full, so
      // the replay ends here; activating the tab runs the real false→true cycle
      // again. An AUTHENTICATED connection has no status only while a replay is
      // on its way: ending it then would make old records look live.
      send('jsonl-status', this.tabId, {
        status: 'watching',
        replayComplete: true,
        ...partialNote(this),
      })
    }
    // Live frames follow the history so canonical rows win on matching ids.
    replayStreams()
  }

  // Live views and fresh snapshots use the same file-ordered window.
  // Keep the 150-row frame cap here too. A single replay once sent
  // 46 MB through IPC and stalled the renderer during JSON parsing.
  if (opts.to) {
    // The catch-up sink paces its own frames; the live batch is not involved.
    for (let at = 0; at < toReplay.length; at += REPLAY_FRAME_ENTRIES) send('jsonl-entries', this.tabId, toReplay.slice(at, at + REPLAY_FRAME_ENTRIES))
    tail()
  } else if (toReplay.length > 0) this.batcher.drainMainThen(toReplay, tail)
  else tail()
}
