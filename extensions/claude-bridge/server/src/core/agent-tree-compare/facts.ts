// The child-agent facts one side of the comparison holds: the engine's native
// journal or the Agents tree Bridge sends the page. Every engine and Bridge are
// read into this one shape, then compared field by field (owner plan, task 5:
// "compare id, parent, model, calls, result and final state with the engine's
// journal"). A field the engine's journal does not hold is a stated limitation,
// never a mismatch; the report names no chat content, only verdicts and sizes.

export type ChildEnd = 'completed' | 'failed' | 'stopped'

export interface ChildFacts {
  id: string
  /** Id of the child that spawned this one; null for the session's own children. */
  parent: string | null
  type?: string
  model?: string
  /** Tool calls the child itself made. */
  calls?: number
  /** The child's final answer. */
  result?: string
  /** The final state; absent while running or when the journal records none. */
  state?: ChildEnd | 'running'
}

export const FIELDS = ['parent', 'type', 'model', 'calls', 'result', 'state'] as const
export type Field = (typeof FIELDS)[number]

export type Verdict = 'match' | 'mismatch' | 'not in native journal' | 'lost by Bridge'

export interface ChildComparison {
  id: string
  type: string
  fields: Record<Field, Verdict>
  /** Size-only notes for mismatched fields (no chat text). */
  notes: string[]
}

export interface Comparison {
  engine: string
  children: ChildComparison[]
  /** In the native journal, absent from Bridge's tree. */
  missing: string[]
  /** In Bridge's tree, absent from the native journal. */
  extra: string[]
  /** Fields this engine's journal never holds, for any child. */
  limitations: Field[]
  ok: boolean
}

const same = (field: Field, a: unknown, b: unknown) =>
  field === 'result' ? String(a).trim() === String(b).trim() : a === b

function describe(field: Field, native: unknown, bridge: unknown): string {
  if (field === 'result')
    return `result: native ${String(native).length} chars, Bridge ${String(bridge ?? '').length} chars`
  if (field === 'parent') return `parent: native ${native ?? 'session'}, Bridge ${bridge ?? 'session'}`
  return `${field}: native ${String(native)}, Bridge ${String(bridge)}`
}

/** Bridge's tree against the native journal, child by child (by native id). */
export function compareTrees(engine: string, native: ChildFacts[], bridge: ChildFacts[]): Comparison {
  const byId = new Map(bridge.map((child) => [child.id, child]))
  const nativeIds = new Set(native.map((child) => child.id))
  const children: ChildComparison[] = []
  const missing: string[] = []
  for (const child of native) {
    const mirror = byId.get(child.id)
    if (!mirror) {
      missing.push(child.id)
      continue
    }
    const fields = {} as Record<Field, Verdict>
    const notes: string[] = []
    for (const field of FIELDS) {
      const want = child[field]
      const got = mirror[field]
      if (want === undefined && field !== 'parent') fields[field] = 'not in native journal'
      else if (got === undefined && field !== 'parent') fields[field] = 'lost by Bridge'
      else if (same(field, want, got)) fields[field] = 'match'
      else fields[field] = 'mismatch'
      if (fields[field] === 'mismatch' || fields[field] === 'lost by Bridge') notes.push(describe(field, want, got))
    }
    children.push({ id: child.id, type: child.type ?? mirror.type ?? '', fields, notes })
  }
  const extra = bridge.filter((child) => !nativeIds.has(child.id)).map((child) => child.id)
  const limitations = FIELDS.filter(
    (field) => children.length > 0 && children.every((c) => c.fields[field] === 'not in native journal'),
  )
  const ok =
    !missing.length &&
    !extra.length &&
    children.every((c) => FIELDS.every((f) => c.fields[f] === 'match' || c.fields[f] === 'not in native journal'))
  return { engine, children, missing, extra, limitations, ok }
}

/** The report for one engine × client cell: verdicts and sizes, no chat text. */
export function markdownReport(result: Comparison, client = ''): string {
  const head = `## ${result.engine}${client ? ` × ${client}` : ''}: ${result.ok ? 'matches the native journal' : 'DIFFERS from the native journal'}`
  const rows = result.children.map((c) => `| ${c.type || '?'} | ${FIELDS.map((f) => c.fields[f]).join(' | ')} |`)
  const lines = [head, '', `| child | ${FIELDS.join(' | ')} |`, `|${' --- |'.repeat(FIELDS.length + 1)}`, ...rows]
  const notes = result.children.flatMap((c) => c.notes.map((n) => `- ${c.type || c.id}: ${n}`))
  if (notes.length) lines.push('', ...notes)
  if (result.missing.length) lines.push('', `Missing from Bridge: ${result.missing.length} child(ren).`)
  if (result.extra.length) lines.push('', `Not in the native journal: ${result.extra.length} child(ren).`)
  if (result.limitations.length)
    lines.push('', `Limitation (the engine's journal holds no ${result.limitations.join(', ')}).`)
  return lines.join('\n') + '\n'
}
