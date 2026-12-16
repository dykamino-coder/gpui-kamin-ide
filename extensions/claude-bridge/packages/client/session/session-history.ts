// The history side of a BridgeSession: ask for pages, hear them and the replay
// status. Holds the segment index only, never records: each page goes to the
// listeners once and is not kept here.
import {
  historyPage,
  historyStatus,
  olderPageRequest,
  segmentRequest,
  type HistoryPage,
  type HistoryStatus,
  type SegmentIndex,
} from './history.js'
import { Channel, type Unsubscribe } from './util.js'

export type HistoryAnswer = { kind: 'older' | 'segment'; page: HistoryPage }

export class SessionHistory {
  private index: SegmentIndex | null = null
  private replayDone = false
  private readonly pages: Channel<HistoryAnswer>
  private readonly statuses: Channel<HistoryStatus>

  /** `fault`: where a listener's error goes (the session's listener-error channel). */
  constructor(
    private readonly send: (frame: { type: string; [field: string]: unknown }) => boolean,
    fault?: (error: unknown) => void,
  ) {
    this.pages = new Channel(fault)
    this.statuses = new Channel(fault)
  }

  /** The compact-segment index the server sent with its last replay, if any. */
  get segmentIndex(): SegmentIndex | null {
    return this.index
  }
  /** The server finished replaying the history of this session. */
  get replayComplete(): boolean {
    return this.replayDone
  }

  /** Ask for the records just older than `beforePos`; false when not connected. */
  older(beforePos: number, range?: { fromTs?: string; toTs?: string }): boolean {
    return this.send(olderPageRequest(beforePos, range))
  }
  /** Ask for the newest page of the archived segment [fromTs, toTs). */
  segment(fromTs: string, toTs: string): boolean {
    return this.send(segmentRequest(fromTs, toTs))
  }

  onPage(listener: (answer: HistoryAnswer) => void): Unsubscribe {
    return this.pages.on(listener)
  }
  onStatus(listener: (status: HistoryStatus) => void): Unsubscribe {
    return this.statuses.on(listener)
  }

  /** The session left its conversation for another: the old index and replay
   *  state go, and listeners hear the boundary (a compacted status) at once. */
  reset(): void {
    this.index = null
    this.replayDone = false
    this.statuses.emit({ status: 'searching', compacted: true })
  }

  /** One server frame; true when it was a history frame. */
  receive(frame: { type: string; [field: string]: unknown }): boolean {
    if (frame.type === 'jsonl:segment-response') {
      const answer = historyPage(frame as { beforePos?: unknown })
      this.pages.emit(answer)
      return true
    }
    if (frame.type !== 'jsonl:status') return false
    const status = historyStatus(frame as { status?: unknown })
    if (status.compacted) this.index = null
    if (status.segmentIndex) this.index = status.segmentIndex
    if (status.replayComplete !== undefined) this.replayDone = status.replayComplete
    this.statuses.emit(status)
    return true
  }
}
