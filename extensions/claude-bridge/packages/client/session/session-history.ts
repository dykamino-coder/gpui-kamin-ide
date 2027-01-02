import type { ClientMessage } from './client-frames.js'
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
  type InvalidPage,
  type SegmentIndex,
} from './history.js'
import { Channel, type Unsubscribe } from './util.js'
import { SessionError, wait, type Lifetime, type WaitOptions } from './wait.js'

export type HistoryAnswer = { kind: 'older' | 'segment'; page: HistoryPage }
/** What names the request an answer belongs to: its kind and range. */
type PageKey = { kind: 'older' | 'segment'; page: Pick<HistoryPage, 'fromTs' | 'toTs' | 'beforePos'> }

/** How long a page request waits for its answer by default. */
export const HISTORY_REQUEST_MS = 30_000

/** What a program sees of a session's history (BridgeSession.history). */
export interface SessionHistoryView {
  /** The compact-segment index the server sent with its last replay, if any. */
  readonly segmentIndex: SegmentIndex | null
  /** The server finished replaying the history of this session. */
  readonly replayComplete: boolean
  /** The page of records just older than `beforePos` (within [fromTs, toTs)).
   *  Rejects with a SessionError: `unsent` (no open session), `invalid` (a malformed answer), `timeout`,
   *  `aborted`, `changed` (the conversation changed) or `closed`. An identical
   *  request while one is open shares its network request and its answer;
   *  each call keeps its own signal and deadline. */
  olderPage(beforePos: number, options?: WaitOptions & { range?: { fromTs?: string; toTs?: string } }): Promise<HistoryPage>
  /** The newest page of the archived segment [fromTs, toTs), as olderPage. */
  segmentPage(fromTs: string, toTs: string, options?: WaitOptions): Promise<HistoryPage>
  /** Ask without waiting; false when not connected. The answer comes to onPage. */
  older(beforePos: number, range?: { fromTs?: string; toTs?: string }): boolean
  segment(fromTs: string, toTs: string): boolean
  onPage(listener: (answer: HistoryAnswer) => void): Unsubscribe
  onStatus(listener: (status: HistoryStatus) => void): Unsubscribe
}

export class SessionHistory implements SessionHistoryView {
  private index: SegmentIndex | null = null
  private replayDone = false
  private readonly pages: Channel<HistoryAnswer>
  private readonly statuses: Channel<HistoryStatus>
  private readonly resets = new Channel<void>()
  private readonly invalid = new Channel<{ kind: 'older' | 'segment'; page: InvalidPage }>()
  /** Open waits per request: while any waits, it is sent again only to another session. */
  private readonly open = new Map<string, { waits: number; ask: () => boolean }>()

  /** `session`: a page asked before the server has accepted it would end its start.
   *  `fault`: where a listener's error goes (the session's listener-error channel). */
  constructor(
    private readonly send: (frame: ClientMessage) => boolean,
    private readonly life: Lifetime,
    private readonly session: () => 'here' | 'coming' | 'none',
    fault?: (error: unknown) => void,
  ) {
    this.pages = new Channel(fault)
    this.statuses = new Channel(fault)
  }

  get segmentIndex(): SegmentIndex | null {
    return this.index
  }
  get replayComplete(): boolean {
    return this.replayDone
  }

  older(beforePos: number, range?: { fromTs?: string; toTs?: string }): boolean {
    return this.session() === 'here' && this.send(olderPageRequest(beforePos, range))
  }
  segment(fromTs: string, toTs: string): boolean {
    return this.session() === 'here' && this.send(segmentRequest(fromTs, toTs))
  }

  olderPage(beforePos: number, options: WaitOptions & { range?: { fromTs?: string; toTs?: string } } = {}): Promise<HistoryPage> {
    const fromTs = options.range?.fromTs ?? ''
    const toTs = options.range?.toTs ?? ''
    const matches = ({ kind, page }: PageKey) => kind === 'older' && page.beforePos === beforePos && page.fromTs === fromTs && page.toTs === toTs
    return this.request(`older|${beforePos}|${fromTs}|${toTs}`, matches, () => this.older(beforePos, options.range), options)
  }

  segmentPage(fromTs: string, toTs: string, options: WaitOptions = {}): Promise<HistoryPage> {
    const matches = ({ kind, page }: PageKey) => kind === 'segment' && page.fromTs === fromTs && page.toTs === toTs
    return this.request(`segment|${fromTs}|${toTs}`, matches, () => this.segment(fromTs, toTs), options)
  }

  onPage(listener: (answer: HistoryAnswer) => void): Unsubscribe {
    return this.pages.on(listener)
  }
  onStatus(listener: (status: HistoryStatus) => void): Unsubscribe {
    return this.statuses.on(listener)
  }

  /** The server has accepted the session: what waited for it, or was asked over a
   *  connection that is gone, is asked now. */
  started(): void {
    for (const { ask } of this.open.values()) ask()
  }

  /** The session left its conversation for another: the old index and replay
   *  state go, open page requests fail with `changed`, and listeners hear the
   *  boundary (a compacted status) at once. */
  reset(): void {
    this.index = null
    this.replayDone = false
    this.resets.emit()
    this.statuses.emit({ status: 'searching', compacted: true })
  }

  /** One server frame; true when it was a history frame. */
  receive(frame: { type: string; [field: string]: unknown }): boolean {
    if (frame.type === 'jsonl:segment-response') {
      const answer = historyPage(frame as { beforePos?: unknown })
      // A malformed answer fails the request it names; listeners hear only pages.
      if (answer.kind === 'invalid') this.invalid.emit({ kind: answer.older ? 'older' : 'segment', page: answer.page })
      else this.pages.emit(answer)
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

  /** One wait for a page. Identical requests share the network request (the
   *  protocol cannot tell their answers apart): it is sent by the first wait
   *  and not again while any identical wait is open; each wait keeps its own
   *  signal and deadline and hears the same answer. */
  private request(key: string, matches: (answer: PageKey) => boolean, ask: () => boolean, options: WaitOptions): Promise<HistoryPage> {
    return wait<HistoryPage>('history page', this.life, options, HISTORY_REQUEST_MS, (resolve, fail) => {
      const offPage = this.pages.on((answer) => matches(answer) && resolve(answer.page))
      const offInvalid = this.invalid.on((answer) => matches(answer) && fail(new SessionError('invalid', answer.page.reason)))
      const offReset = this.resets.on(() => fail(new SessionError('changed', 'The conversation changed before the page came')))
      const asked = this.open.get(key) ?? { waits: 0, ask }
      this.open.set(key, asked)
      if (!asked.waits++ && !ask() && this.session() !== 'coming') fail(new SessionError('unsent', 'The history request could not be sent: no open session'))
      return () => {
        offPage()
        offInvalid()
        offReset()
        if (!--asked.waits) this.open.delete(key)
      }
    })
  }
}
