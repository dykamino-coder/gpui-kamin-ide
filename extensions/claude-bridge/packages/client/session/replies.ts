// The engine's answers in a BridgeSession, typed: the assistant's text as it
// streams (`streaming:entry` boundaries and `streaming:delta` appends), the
// committed reply once it is in the transcript (`jsonl:entries`), and the turn
// starting and ending (`session:activity`). Every engine the server runs
// speaks these frames. Subagent (sidechain) messages are not the chat's reply.
import type { ContentBlock, TranscriptRecord } from './history.js'
import { SessionActivity } from './session-activity.js'
import { appendStreamingText, type StreamingTextDelta } from './streaming-delta.js'
import { Channel, type Unsubscribe } from './util.js'

export interface AssistantReply {
  messageId: string
  /** The text blocks so far (the whole reply once `final`). */
  text: string
  thinking: string
  /** Committed to the transcript; a streaming reply is not. */
  final: boolean
  /** Part of a history replay after (re)connecting, not a new answer. */
  replayed: boolean
  /** The conversation the session was bound to when it came. */
  conversationId: string | null
}

export interface TurnChange {
  working: boolean
}

/** The text and thinking of a record's content. */
export function recordText(record: Pick<TranscriptRecord, 'message'>): { text: string; thinking: string } {
  const content = record.message?.content
  if (typeof content === 'string') return { text: content, thinking: '' }
  const blocks = Array.isArray(content) ? content : []
  const join = (kind: 'text' | 'thinking') =>
    blocks.flatMap((block) => (block?.type === kind && typeof block[kind] === 'string' ? [block[kind] as string] : [])).join('\n')
  return { text: join('text'), thinking: join('thinking') }
}

const STREAMING_LIMIT = 64
const SEEN_LIMIT = 1024

export class SessionReplies {
  private readonly replies: Channel<AssistantReply>
  private readonly turns: Channel<TurnChange>
  private readonly activity = new SessionActivity()
  private readonly streaming = new Map<string, { __streaming: true; message: { id: string; content: ContentBlock[] } }>()
  private readonly committed = new Set<string>()
  private busy = false

  /** `context`: the bound conversation, and whether the history replay is done. */
  constructor(
    private readonly context: { conversationId(): string | null; replayComplete(): boolean },
    fault: (error: unknown) => void,
  ) {
    this.replies = new Channel(fault)
    this.turns = new Channel(fault)
  }

  /** The engine is in a turn (the last activity said so). */
  get working(): boolean {
    return this.busy
  }
  onReply(listener: (reply: AssistantReply) => void): Unsubscribe {
    return this.replies.on(listener)
  }
  onTurn(listener: (turn: TurnChange) => void): Unsubscribe {
    return this.turns.on(listener)
  }

  /** One admitted server frame. */
  receive(frame: { type: string; [field: string]: unknown }): void {
    if (frame.type === 'streaming:entry') this.snapshot(frame.entry as TranscriptRecord | undefined)
    else if (frame.type === 'streaming:delta') this.delta(frame as unknown as StreamingTextDelta)
    else if (frame.type === 'jsonl:entries' && Array.isArray(frame.entries)) for (const record of frame.entries as TranscriptRecord[]) this.commit(record)
    else if (frame.type === 'session:activity') this.turn(frame)
  }

  /** The conversation changed: nothing streaming belongs to the new one. */
  reset(): void {
    this.streaming.clear()
  }

  private snapshot(entry: TranscriptRecord | undefined): void {
    const id = entry?.message?.id
    if (!entry || !id || entry.isSidechain || !Array.isArray(entry.message?.content)) return
    const copy = { __streaming: true as const, message: { id, content: entry.message.content.map((block) => ({ ...block })) } }
    this.streaming.delete(id)
    this.streaming.set(id, copy)
    if (this.streaming.size > STREAMING_LIMIT) this.streaming.delete(this.streaming.keys().next().value!)
    this.emit(id, copy, false)
  }

  private delta(delta: StreamingTextDelta): void {
    const entry = this.streaming.get(delta.msgId)
    if (entry && appendStreamingText(entry, delta)) this.emit(delta.msgId, entry, false)
  }

  private commit(record: TranscriptRecord): void {
    if (record?.type !== 'assistant' || record.isSidechain) return
    const id = record.message?.id ?? record.uuid
    if (!id || this.committed.has(id)) return
    this.committed.add(id)
    if (this.committed.size > SEEN_LIMIT) this.committed.delete(this.committed.values().next().value!)
    this.streaming.delete(id)
    this.emit(id, record, true)
  }

  private turn(frame: { type: string; [field: string]: unknown }): void {
    const { isWorking } = this.activity.read(frame as never)
    if (isWorking === undefined || isWorking === this.busy) return
    this.busy = isWorking
    this.turns.emit({ working: isWorking })
  }

  private emit(messageId: string, record: Pick<TranscriptRecord, 'message'>, final: boolean): void {
    const { text, thinking } = recordText(record)
    const replayed = !this.context.replayComplete()
    this.replies.emit({ messageId, text, thinking, final, replayed, conversationId: this.context.conversationId() })
  }
}
