// The engine's answers in a BridgeSession, typed: the assistant's text as it
// streams (`streaming:entry` boundaries and `streaming:delta` appends), the
// committed reply once it is in the transcript (`jsonl:entries`), and the turn
// starting and ending (`session:activity`). Every engine the server runs
// speaks these frames. Subagent (sidechain) messages are not the chat's reply.
import { assistantBlocks, mergeAssistantEntry } from './assistant-parts.js'
import type { ContentBlock, TranscriptRecord } from './history.js'
import { progressNotes } from './progress-notes.js'
import { isSubagentRecord } from './transcript-roles.js'
import { SessionActivity } from './session-activity.js'
import { appendStreamingText, type StreamingTextDelta } from './streaming-delta.js'
import { Channel, keepLatest, type Unsubscribe } from './util.js'

export interface AssistantReply {
  messageId: string
  /** The text blocks so far (the whole reply once `final`). */
  text: string
  thinking: string
  /** Claude's notes on its work between tool calls, in order; `thinking` has them too. */
  notes: string[]
  /** Committed to the transcript; a streaming reply is not. */
  final: boolean
  /** Seen only in the transcript replay. A new chat may first write its
   *  transcript after taking the first question, including its answer. */
  replayed: boolean
  /** The conversation the session was bound to when it came. */
  conversationId: string | null
}

export interface TurnChange {
  working: boolean
}

/** The text and thinking of a record's content, and which of the thinking are notes (progress-notes.ts). */
export function recordText(record: Pick<TranscriptRecord, 'message' | 'thinkingDisplay'>): { text: string; thinking: string; notes: string[] } {
  const content = record.message?.content
  if (typeof content === 'string') return { text: content, thinking: '', notes: [] }
  const text: string[] = []
  const thinking: string[] = []
  // A record off the wire is unchecked: a block may lack its field.
  for (const block of assistantBlocks(record)) {
    if (block?.type === 'text' && typeof block.text === 'string') text.push(block.text)
    else if (block?.type === 'thinking' && typeof block.thinking === 'string') thinking.push(block.thinking)
  }
  return { text: text.join('\n'), thinking: thinking.join('\n'), notes: progressNotes(record).map(note => note.text) }
}

const MESSAGE_LIMIT = 64
const SEEN_LIMIT = 1024

// Everything below the channels belongs to the bound conversation: reset() on
// a conversation change drops all of it, a reconnect to the same conversation
// keeps it (so a repeated record is still not a new reply).
export class SessionReplies {
  private readonly replies: Channel<AssistantReply>
  private readonly turns: Channel<TurnChange>
  private activity = new SessionActivity()
  private readonly streaming = new Map<string, { __streaming: true; message: { id: string; content: ContentBlock[] | string } }>()
  /** Committed records seen (by uuid): a repeat is not a new block. */
  private readonly committed = new Set<string>()
  /** The latest messages joined so far from their records. */
  private readonly messages = new Map<string, TranscriptRecord>()
  /** Messages seen streaming in this session (their commit is live). */
  private readonly streamed = new Set<string>()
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

  /** The conversation changed: nothing of the old one (its streams, the
   *  records seen, its turn) belongs to the new one. A running turn ends. */
  reset(): void {
    this.committed.clear()
    this.restarted()
  }

  // A replacement CLI has its own stream and turn. A replay of the same
  // conversation must not publish its already committed records twice.
  restarted(): void {
    this.streaming.clear()
    this.messages.clear()
    this.streamed.clear()
    this.activity = new SessionActivity()
    if (!this.busy) return
    this.busy = false
    this.turns.emit({ working: false })
  }

  private snapshot(entry: TranscriptRecord | undefined): void {
    const id = entry?.message?.id
    const content = entry?.message?.content
    if (!entry || !id || isSubagentRecord(entry) || (typeof content !== 'string' && !Array.isArray(content))) return
    const copy = { __streaming: true as const, message: {
      id, content: typeof content === 'string' ? content : content.map(block => ({ ...block })),
    } }
    keepLatest(this.streaming, id, copy, MESSAGE_LIMIT)
    remember(this.streamed, id)
    this.emit(id, copy, false, false)
  }

  private delta(delta: StreamingTextDelta): void {
    const entry = this.streaming.get(delta.msgId)
    if (entry && appendStreamingText(entry, delta)) this.emit(delta.msgId, entry, false, false)
  }

  /** One committed record. A message the engine writes as several records
   *  (one per block, the same message id) is joined as each record comes and
   *  reported whole so far; a record seen before (a repeat, a replay) is not new. */
  private commit(record: TranscriptRecord): void {
    if (record?.type !== 'assistant' || isSubagentRecord(record)) return
    const id = record.message?.id ?? record.uuid
    const key = record.uuid ?? id
    if (!id || !key || this.committed.has(key)) return
    remember(this.committed, key)
    const prior = this.messages.get(id)
    const message = prior ? mergeAssistantEntry(prior, record) : record
    keepLatest(this.messages, id, message, MESSAGE_LIMIT)
    this.streaming.delete(id)
    this.emit(id, message, true, !this.context.replayComplete() && !this.streamed.has(id))
  }

  private turn(frame: { type: string; [field: string]: unknown }): void {
    const { isWorking } = this.activity.read(frame as never)
    if (isWorking === undefined || isWorking === this.busy) return
    this.busy = isWorking
    this.turns.emit({ working: isWorking })
  }

  private emit(messageId: string, record: Pick<TranscriptRecord, 'message'>, final: boolean, replayed: boolean): void {
    this.replies.emit({ messageId, ...recordText(record), final, replayed, conversationId: this.context.conversationId() })
  }
}

function remember(seen: Set<string>, id: string): void {
  seen.add(id)
  if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value!)
}
