// What the Todos and Plan panels show of a whole transcript, folded from its
// rows as the server reads them. A page holds only the newest part of a chat,
// so a list written long ago is not among its rows: the panels take it from
// here and apply their rows after `end` on top (TaskReader of the client library).
//
// The result is rows of the transcript's own kind, so the panels keep one
// reader: the newest confirmed list with any newer call, and per task its
// call, its number and one update with every change so far.
import { stripMcpPrefix } from '@kamin/bridge-client/transcript'
import type { TaskHistory } from '@kamin/bridge-client/chat-view'
import type { JsonlEntry } from './jsonl-types'
import { parseTodos } from './todos'

export type { TaskHistory }

type Span = [number, number]
type Input = Record<string, unknown>
interface Call {
  id: string
  name: string
  input: Input
  at?: string | undefined
  /** Its place among the calls: a change made before the task exists is not one to it. */
  order: number
  /** The calls and the places of the rows it was read from. */
  calls: string[]
  spans: Span[]
}
interface Task extends Call {
  number?: string
  update?: { input: Input; at?: string | undefined }
}

const MAX_TASKS = 500
/** Calls without an answer. An older one counts as done, as the panels show it. */
const MAX_OPEN = 32
const MAX_TEXT = 4096
const CREATED = /Task #(\S{1,128}?) created successfully/

const text = (value: unknown) => (typeof value === 'string' ? value.slice(0, MAX_TEXT) : undefined)
const record = (value: unknown): Input | undefined =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Input) : undefined

function taskFields(input: Input): Input {
  const { subject, description, activeForm, status, metadata } = input
  const fields = { subject: text(subject), description: text(description), activeForm: text(activeForm), status: text(status), metadata: record(metadata) }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined))
}

function taskNumber(content: unknown): string | undefined {
  const parts = Array.isArray(content) ? content.map((part) => part?.text) : [content]
  for (const part of parts) {
    const found = typeof part === 'string' && CREATED.exec(part)?.[1]
    if (found) return found
  }
  return undefined
}

export class TaskHistoryIndex {
  private lists = new Map<string, Call>()
  private tasks = new Map<string, Task>()
  private numbers = new Map<string, Task>()
  private updates = new Map<string, Call & { done?: boolean }>()
  /** The first result goes out even when empty: a rewritten transcript replaces the lists of the old one. */
  private dirty = true
  private end = 0
  private order = 0

  clone(): TaskHistoryIndex {
    const next = new TaskHistoryIndex()
    next.lists = structuredClone(this.lists)
    next.updates = structuredClone(this.updates)
    next.tasks = structuredClone(this.tasks)
    next.numbers = new Map([...this.numbers].map(([number, task]) => [number, next.tasks.get(task.id)!]))
    next.end = this.end
    next.order = this.order
    return next
  }

  /** `only`: the calls to read of this row, when a saved state is read back. */
  add(entry: JsonlEntry, span?: Span, only?: ReadonlySet<string>): void {
    if (span) this.end = span[1]
    const content = entry.message?.content
    if (!Array.isArray(content)) return
    const spans = span ? [span] : []
    for (const block of content) {
      if (entry.type === 'assistant' && block?.type === 'tool_use' && block.id && (!only || only.has(block.id))) {
        const name = stripMcpPrefix(String(block.name ?? ''))
        this.call({ id: block.id, name, input: record(block.input) ?? {}, at: text(entry.timestamp), order: this.order++, calls: [block.id], spans })
      } else if (entry.type === 'user' && block?.type === 'tool_result')
        this.result(block.tool_use_id, block.is_error === true, block.content, spans)
    }
  }

  private call(call: Call): void {
    const { id, name, input } = call
    if (this.lists.has(id) || this.tasks.has(id) || this.updates.has(id)) return
    if (name === 'TodoWrite') {
      const todos = parseTodos(input.todos)
      if (typeof todos === 'string') return
      if (this.lists.size === MAX_OPEN) this.lists.delete(this.lists.keys().next().value!)
      this.lists.set(id, { ...call, input: { todos } })
    } else if (name === 'TaskCreate') {
      if (this.tasks.size === MAX_TASKS) this.remove(this.tasks.values().next().value!)
      this.tasks.set(id, { ...call, input: taskFields(input) })
    } else if (name === 'TaskUpdate' && input.taskId != null) {
      this.updates.set(id, { ...call, input: { ...taskFields(input), taskId: String(input.taskId) } })
      this.settle()
    } else return
    this.dirty = true
  }

  private result(id: string, failed: boolean, content: unknown, spans: Span[]): void {
    const list = this.lists.get(id)
    const task = this.tasks.get(id)
    const update = this.updates.get(id)
    const call = list ?? task ?? update
    if (!call) return
    this.dirty = true
    call.spans = [...call.spans, ...spans]
    if (list) {
      if (failed) this.lists.delete(id)
      else for (const older of this.lists.keys()) if (older === id) break; else this.lists.delete(older)
    } else if (task) {
      if (failed) this.remove(task)
      else if ((task.number = taskNumber(content))) this.numbers.set(task.number, task)
    } else if (update) {
      if (failed) this.updates.delete(id)
      else update.done = true
      this.settle()
    }
  }

  /** Updates apply in the order they were made, whichever is answered first. */
  private settle(): void {
    for (const [id, { done, input, at, order, calls, spans }] of this.updates) {
      if (!done && this.updates.size <= MAX_OPEN) return
      this.updates.delete(id)
      const { taskId, ...change } = input
      const task = this.numbers.get(String(taskId))
      if (!task || task.order > order) continue
      if (change.status === 'deleted') {
        this.remove(task)
        continue
      }
      const before = task.update
      const metadata = change.metadata ? { metadata: { ...record(before?.input.metadata), ...record(change.metadata) } } : {}
      task.update = { input: { ...before?.input, ...change, ...metadata, taskId }, at: at ?? before?.at }
      task.calls = [...task.calls, ...calls]
      task.spans = [...task.spans, ...spans]
    }
  }

  private remove(task: Task): void {
    this.tasks.delete(task.id)
    if (task.number && this.numbers.get(task.number) === task) this.numbers.delete(task.number)
  }

  /** The rows, when they changed since the last call. */
  snapshot(): TaskHistory | undefined {
    if (!this.dirty) return undefined
    this.dirty = false
    const row = (id: string, name: string, input: Input, timestamp?: string) =>
      ({ type: 'assistant', timestamp, message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } })
    const rows: unknown[] = [...this.lists.values()].map((call) => row(call.id, call.name, call.input, call.at))
    for (const { id, name, input, at, number, update } of this.tasks.values()) {
      rows.push(row(id, name, input, at))
      if (number) {
        const content = [{ type: 'tool_result', tool_use_id: id, content: `Task #${number} created successfully` }]
        rows.push({ type: 'user', message: { role: 'user', content } })
      }
      if (update) rows.push(row(`${id}:update`, 'TaskUpdate', update.input, update.at))
    }
    for (const { id, name, input, at } of this.updates.values()) rows.push(row(id, name, input, at))
    return { rows, end: this.end }
  }

  /** Where the rows read so far end. */
  get readTo(): number {
    return this.end
  }

  /** What reading the transcript again needs to arrive at this state: positions
   *  and call ids, no text. */
  checkpoint(): { calls: string[]; spans: Span[]; end: number } {
    const kept = [...this.lists.values(), ...this.tasks.values(), ...this.updates.values()]
    const spans = new Map(kept.flatMap((call) => call.spans).map((span) => [span[0], span]))
    return { calls: kept.flatMap((call) => call.calls), spans: [...spans.values()].sort(([a], [b]) => a - b), end: this.end }
  }

  /** The rows of a checkpoint were read: the ones up to its end add nothing more. */
  restored(end: number): void {
    this.end = end
  }
}
