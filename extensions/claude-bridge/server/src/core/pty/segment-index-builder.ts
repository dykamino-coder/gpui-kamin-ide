import { ConversationMessageCounter } from '@kamin/bridge-contracts/conversation-messages'
import { TaskHistoryIndex } from '@kamin/bridge-contracts/task-history-index'
import { AgentHistoryIndex } from '@kamin/bridge-client/transcript'
import type { ChildAgentIndex } from './child-agent-index'
import { isPromptEntry, type SegmentBoundary, type SegmentIndex } from './segment-index'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export type { SegmentIndex } from './segment-index'

/** Streaming segment counters, the lists of the Todos and Plan panels, and
 *  bounded child lifecycle metadata: the main transcript's spawns, and the
 *  session's child-agent index when one is given. */
export class SegmentIndexBuilder {
  private agents = new AgentHistoryIndex()
  private tasks = new TaskHistoryIndex()
  private boundaries: SegmentBoundary[] = []
  private counts: number[] = []
  private current = 0
  private messages = new ConversationMessageCounter()
  private prompt: string | undefined

  constructor(private readonly children?: ChildAgentIndex) {}

  clone(): SegmentIndexBuilder {
    const copy = new SegmentIndexBuilder(this.children)
    copy.boundaries = [...this.boundaries]
    copy.counts = [...this.counts]
    copy.current = this.current
    copy.messages = this.messages.clone()
    copy.prompt = this.prompt
    copy.agents = this.agents.clone()
    copy.tasks = this.tasks.clone()
    return copy
  }

  checkpoint() {
    return {
      counts: this.counts,
      boundaries: this.boundaries,
      current: this.current,
      messages: this.messages.checkpoint(),
      prompt: this.prompt,
    }
  }

  static resume(saved: ReturnType<SegmentIndexBuilder['checkpoint']>, children?: ChildAgentIndex) {
    const builder = new SegmentIndexBuilder(children)
    builder.counts = saved.counts
    builder.boundaries = saved.boundaries
    builder.current = saved.current
    builder.messages = ConversationMessageCounter.resume(saved.messages)
    builder.prompt = saved.prompt
    return builder
  }

  replayAgent(entry: JsonlEntry): void {
    this.agents.add(entry)
  }

  replayTask(entry: JsonlEntry, span: [number, number], calls: ReadonlySet<string>): void {
    this.tasks.add(entry, span, calls)
  }

  tasksReplayed(end: number): void {
    this.tasks.restored(end)
  }

  /** Where the rows of the lists are: a checkpoint keeps no text of the chat. */
  taskCheckpoint() {
    return this.tasks.checkpoint()
  }

  add(e: JsonlEntry, pos?: number, end?: number, onAgentChange?: () => void): void {
    if (pos !== undefined) {
      this.tasks.add(e, end === undefined ? undefined : [pos, end])
      if (onAgentChange) {
        if (this.agents.addTracked(e)) onAgentChange()
      } else this.agents.add(e)
    }
    if (e.type === 'system' && (e as { subtype?: string }).subtype === 'compact_boundary') {
      const ts = String(e.timestamp ?? '')
      if (ts) {
        this.counts.push(this.current)
        this.boundaries.push({
          ts,
          ...(pos === undefined ? {} : { pos }),
          ...(this.prompt ? { turnStart: this.prompt } : {}),
        })
        this.current = 0
        this.messages = new ConversationMessageCounter()
      }
      // ts-less divider: no split — the next segment folds into this slot.
      return
    }
    if (isPromptEntry(e) && e.timestamp) this.prompt = String(e.timestamp)
    this.current += this.messages.add(e)
  }

  /** `childAgents` goes out whole when it changed, or when the main spawns it
   *  links to did; a client keeps the last list it received. */
  build(publish = true): SegmentIndex {
    const agentRows = publish ? this.agents.snapshot() : undefined
    const lists = publish ? this.tasks.snapshot() : undefined
    const childAgents = publish ? this.children?.take(this.agents.links(), !!agentRows) : undefined
    return {
      boundaries: [...this.boundaries],
      counts: [...this.counts, this.current],
      ...(agentRows && { agentRows }),
      ...(lists && { lists }),
      ...(childAgents && { childAgents }),
    }
  }
}
