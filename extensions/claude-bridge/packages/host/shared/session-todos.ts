import { parseTodos, serializeTodos } from '@kamin/bridge-contracts/todo-view'
import { stripMcpPrefix, cacheReorderIfNeeded, inCacheFileOrder } from '@kamin/bridge-client/host'

interface Entry {
  _pos?: number
  _ord?: number
  type?: string
  message?: { content?: unknown }
}

function todoCall(block: { type?: unknown; name?: unknown } | null): boolean {
  return block?.type === 'tool_use' && typeof block.name === 'string' && stripMcpPrefix(block.name) === 'TodoWrite'
}

// Tail-first replay can put a receipt before its call in memory. Collect
// the call IDs first and order just their rows, including late corrections.
function replayRows(rows: readonly Entry[]): Entry[] {
  const ids = new Set<string>()
  for (const row of rows) {
    if (row.type !== 'assistant') continue
    const blocks = row.message?.content
    if (!Array.isArray(blocks)) continue
    for (const block of blocks) if (todoCall(block) && block.id) ids.add(block.id)
  }
  if (!ids.size) return []
  return rows.filter(row => {
    const blocks = row.message?.content
    if (!Array.isArray(blocks)) return false
    if (row.type === 'assistant') return blocks.some(block => ids.has(block?.id) && todoCall(block))
    return row.type === 'user' && blocks.some(b => b?.type === 'tool_result' && ids.has(b.tool_use_id))
  })
}

function confirmedTodos(rows: readonly Entry[]) {
  let order: number[] | undefined
  if (!inCacheFileOrder(rows)) {
    rows = replayRows(rows)
    order = cacheReorderIfNeeded(rows)
  }
  const results = new Map<string, boolean>()
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[order?.[i] ?? i]!
    const blocks = row.message?.content
    if (!Array.isArray(blocks)) continue
    for (let j = blocks.length - 1; j >= 0; j--) {
      const block = blocks[j]
      if (row.type === 'user' && block?.type === 'tool_result') {
        const id = block.tool_use_id
        if (typeof id === 'string' && id && !results.has(id)) results.set(id, block.is_error !== true)
      } else if (row.type === 'assistant' && todoCall(block) && results.get(block.id)) {
        const items = parseTodos(block.input?.todos)
        if (typeof items !== 'string') return items
      }
    }
  }
}

/** One connection's replacement list. Read the existing transcript lazily,
 * once per cache revision. Even an empty live replacement ends recovery. */
export class SessionTodos {
  private value?: string
  private dirty = true
  private writes = 0

  /** A clear or session switch invalidates pending approvals even if the text is unchanged. */
  get revision(): number { return this.writes }

  constructor(private history?: () => readonly Entry[]) {}

  /** Release the history reader held by outstanding calls before changing owners. */
  nextSession(): SessionTodos {
    this.json = undefined
    return new SessionTodos()
  }

  private mirror?: string

  restoreMirror(rows: readonly unknown[]): void {
    if (!this.history) return
    const snapshot = confirmedTodos(rows as Entry[])
    this.mirror = snapshot && serializeTodos(snapshot)
    this.dirty = true
  }

  /** The list read so far stands until a later write replaces it. */
  settle(): void {
    if (this.history) this.mirror = this.json
  }

  historyChanged(reset = false): void {
    if (reset) this.mirror = undefined
    this.dirty = true
  }

  get json(): string | undefined {
    if (this.history && this.dirty) {
      const snapshot = confirmedTodos(this.history())
      this.value = snapshot ? serializeTodos(snapshot) : this.mirror
      this.dirty = false
    }
    return this.value
  }

  set json(json: string | undefined) {
    this.writes++
    this.mirror = undefined
    this.history = undefined
    this.value = json
  }
}
