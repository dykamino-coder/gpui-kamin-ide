// Reads the task calls of a chat as it grows: what was read stays, and only new
// rows are looked at. The plan (plan.ts) and the todo list (todos.ts) are built from it.
import { stripMcpPrefix } from '../../session/mcp-tool-name.js'
import type { ChatBlock, ChatRow } from '../chat-row.js'

/** The lists of a whole transcript as rows, as the server's index sends them.
 * What the transcript says before the byte `end` is in them. */
export interface TaskHistory {
  rows: unknown[]
  end: number
}

export interface TaskSource {
  /** The rows of the chat you hold, oldest first. */
  rows: readonly ChatRow[]
  /** The server's lists: a chat holds only the newest part of a long
   * transcript, so its rows are applied from where these end. */
  history?: TaskHistory | undefined
  /** How many of the first rows are those of the last read. Without it all is read again. */
  unchanged?: number | undefined
}

export interface TaskCall {
  block: ChatBlock
  timestamp: string | undefined
}

export interface TaskCalls<T> {
  calls: readonly TaskCall[]
  result: (id?: string) => ChatBlock | undefined
  /** The last value, when the calls before `from` still hold for it. */
  previous: T | null
  from: number
}

interface State {
  history: TaskHistory | undefined
  length: number
  calls: TaskCall[]
  ids: Map<string, string>
  results: Map<string, number>
}

/** One for each chat. Keeps only task calls and result positions: file reads and
 * images must neither evict task confirmations nor stay alive here.
 * A result can arrive before its call during replay. */
export class TaskReader<T> {
  private state: State | undefined
  private value: T | null = null
  private readonly kind: 'plan' | 'todos'
  private readonly build: (calls: TaskCalls<T>) => T | null

  constructor(kind: 'plan' | 'todos', build: (calls: TaskCalls<T>) => T | null) {
    this.kind = kind
    this.build = build
  }

  /** The list now, the same object while nothing in it changed. */
  read({ rows, history, unchanged }: TaskSource): T | null {
    const older = (history?.rows ?? []) as readonly ChatRow[]
    const length = older.length + rows.length
    const rowAt = (i: number) => (i < older.length ? older[i] : rows[i - older.length])
    if (!length) {
      this.state = undefined
      return (this.value = null)
    }
    let state = this.state
    const reset = !state || unchanged === undefined || state.history !== history || length < state.length ||
      unchanged < state.length - older.length
    if (!state || reset) this.state = state = { history, length: 0, calls: [], ids: new Map(), results: new Map() }
    const { calls, ids, results } = state
    let changed = reset
    // Only appended edits can start from the prior plan. Confirmations,
    // refusals and new creations can change ids or undo earlier calls.
    let from = calls.length
    for (let i = state.length; i < length; i++) {
      const row = rowAt(i)!
      if (history && i >= older.length && row._pos! < history.end) continue
      const blocks = row.message?.content
      if (!Array.isArray(blocks)) continue
      for (const block of blocks) {
        if (row.type === 'assistant' && block?.type === 'tool_use') {
          const name = stripMcpPrefix(String(block.name ?? ''))
          if (this.kind === 'plan' ? name !== 'TaskCreate' && name !== 'TaskUpdate' : name !== 'TodoWrite') continue
          if (name === 'TaskCreate') from = 0
          calls.push({ block, timestamp: row.timestamp })
          if (block.id) ids.set(block.id, name)
          changed = true
        } else if (row.type === 'user' && block?.type === 'tool_result' && block.tool_use_id) {
          const id = block.tool_use_id
          if (this.kind === 'todos') {
            // Tail-first replay can deliver a refusal before its call. Keep
            // only unresolved failures and invalidate only a known list.
            if (block.is_error === true) results.set(id, i)
            else if (!results.delete(id)) continue
            if (ids.has(id)) changed = true
            continue
          }
          // A first success simply confirms an optimistic edit. A later
          // correction may replace a failure and must replay the plan.
          const confirmedEdit = !block.is_error && ids.get(id) === 'TaskUpdate' && !results.has(id)
          results.set(id, i)
          if (!confirmedEdit && ids.has(id)) {
            changed = true
            from = 0
          }
        }
      }
    }
    state.length = length
    if (!changed) return this.value
    const result = (id?: string) => {
      const index = id ? results.get(id) : undefined
      if (index === undefined) return
      const blocks = rowAt(index)?.message?.content
      if (!Array.isArray(blocks)) return
      for (let i = blocks.length - 1; i >= 0; i--) {
        const b = blocks[i]
        if (b?.type === 'tool_result' && b.tool_use_id === id) return b
      }
      return
    }
    return (this.value = this.build({ calls, result, previous: from ? this.value : null, from }))
  }
}
