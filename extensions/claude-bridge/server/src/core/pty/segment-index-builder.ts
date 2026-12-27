import { TaskHistoryIndex } from '@kamin/bridge-contracts/task-history-index'
import { ToolUsageIndex } from '@kamin/bridge-contracts/tool-usage-index'
import { AgentHistoryIndex, BranchSegments } from '@kamin/bridge-client/transcript'
import type { ChildAgentIndex } from './child-agent-index'
import { isPromptEntry, type SegmentIndex } from './segment-index'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

export type { SegmentIndex } from './segment-index'

/** Streaming segment counters, the lists of the Todos and Plan panels, and
 *  bounded child lifecycle metadata: the main transcript's spawns, and the
 *  session's child-agent index when one is given. */
export class SegmentIndexBuilder {
  private agents = new AgentHistoryIndex()
  private tasks = new TaskHistoryIndex()
  private tools = new ToolUsageIndex()

  private branch = new BranchSegments()
  /** By segment position: the prompt of the turn its boundary cut. */
  private turnStarts = new Map<number, string>()
  /** Rows read without a file position (the whole transcript in memory). */
  private rows = 0
  private prompt: string | undefined

  constructor(private readonly children?: ChildAgentIndex) {}

  get toolCalls(): number {
    return this.tools.total
  }

  clone(): SegmentIndexBuilder {
    const copy = new SegmentIndexBuilder(this.children)
    copy.branch = BranchSegments.resume(this.branch.checkpoint())
    copy.turnStarts = new Map(this.turnStarts)
    copy.rows = this.rows
    copy.prompt = this.prompt
    copy.agents = this.agents.clone()
    copy.tasks = this.tasks.clone()
    copy.tools = ToolUsageIndex.resume(this.tools.checkpoint())
    return copy
  }

  checkpoint() {
    return {
      branch: this.branch.checkpoint(),
      tools: this.tools.checkpoint(),
      turnStarts: [...this.turnStarts],
      prompt: this.prompt,
    }
  }

  static resume(saved: ReturnType<SegmentIndexBuilder['checkpoint']>, children?: ChildAgentIndex) {
    const builder = new SegmentIndexBuilder(children)
    builder.branch = BranchSegments.resume(saved.branch)
    builder.tools = ToolUsageIndex.resume(saved.tools)
    builder.turnStarts = new Map(saved.turnStarts)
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
    this.tools.add(e)
    if (pos !== undefined) {
      this.tasks.add(e, end === undefined ? undefined : [pos, end])
      if (onAgentChange) {
        if (this.agents.addTracked(e)) onAgentChange()
      } else this.agents.add(e)
    }
    const at = pos ?? this.rows++
    this.branch.add(e, at, end)
    // A ts-less divider splits nothing: the next segment folds into this slot.
    if (e.type === 'system' && (e as { subtype?: string }).subtype === 'compact_boundary') {
      if (this.prompt) this.turnStarts.set(at, this.prompt)
    } else if (isPromptEntry(e) && e.timestamp) this.prompt = String(e.timestamp)
  }

  /** `childAgents` goes out whole when it changed, or when the main spawns it
   *  links to did; a client keeps the last list it received. */
  build(publish = true): SegmentIndex {
    const agentRows = publish ? this.agents.snapshot() : undefined
    const lists = publish ? this.tasks.snapshot() : undefined
    const childAgents = publish ? this.children?.take(this.agents.links(), !!agentRows) : undefined
    const { segments, left } = this.branch
    return {
      boundaries: segments.slice(1).map(({ at, ts }) => {
        const turnStart = this.turnStarts.get(at)
        return { ts: ts!, ...(this.rows === 0 && { pos: at }), ...(turnStart && { turnStart }) }
      }),
      counts: segments.map((segment) => segment.count),
      toolUsage: this.tools.snapshot(),
      ...(left.length && { left: [...left] }),
      ...(agentRows && { agentRows }),
      ...(lists ? { lists } : publish && this.tasks.readTo && { listsReadTo: this.tasks.readTo }),
      ...(childAgents && { childAgents }),
    }
  }
}
