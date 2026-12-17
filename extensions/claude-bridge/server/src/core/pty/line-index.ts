type Predicate = (line: string) => boolean
const indexes = new WeakMap<readonly string[], LineIndex>()
export const nonemptyLine: Predicate = (line) => !!line.trim()
export const borderLine: Predicate = (line) => /^\s*─{4,}\s*$/.test(line)

/** Index predicates over the cached viewport, without rescanning retained text.
 * A circular origin makes scrolling one removal and one insertion. Queries
 * and damaged-row updates visit logarithmically many numeric tree nodes. */
export class LineIndex {
  private offset = 0
  private size = 0
  private capacity = 1
  private trees = new Map<Predicate, Int32Array>()
  revision = 0

  constructor(private readonly lines: readonly string[]) {
    indexes.set(lines, this)
  }

  resize(): void {
    if (this.size === this.lines.length) return
    this.size = this.lines.length
    this.offset = 0
    this.capacity = 1
    while (this.capacity < this.size) this.capacity *= 2
    const predicates = [...this.trees.keys()]
    this.trees.clear()
    for (const predicate of predicates) this.tree(predicate)
    this.revision++
  }

  update(row: number): void {
    const physical = (row + this.offset) % this.size
    for (const [predicate, tree] of this.trees) this.set(tree, physical, predicate(this.lines[row] ?? ''))
    this.revision++
  }

  scroll(): void {
    if (!this.size) return
    this.offset = (this.offset + 1) % this.size
    // The exposed row is blank until xterm paints it.
    for (const [predicate, tree] of this.trees) this.set(tree, (this.offset + this.size - 1) % this.size, predicate(''))
    this.revision++
  }

  last(predicate: Predicate, before: number): number {
    const end = Math.min(before, this.size)
    if (end <= 0) return -1
    const tree = this.tree(predicate)
    const upper = this.offset + end
    if (upper > this.size) {
      const physical = this.find(tree, 1, 0, this.capacity, 0, upper - this.size)
      if (physical >= 0) return physical + this.size - this.offset
    }
    const physical = this.find(tree, 1, 0, this.capacity, this.offset, Math.min(upper, this.size))
    return physical < 0 ? -1 : physical - this.offset
  }

  private tree(predicate: Predicate): Int32Array {
    let tree = this.trees.get(predicate)
    if (!tree) {
      tree = new Int32Array(this.capacity * 2).fill(-1)
      for (let row = 0; row < this.size; row++)
        this.set(tree, (row + this.offset) % this.size, predicate(this.lines[row] ?? ''))
      this.trees.set(predicate, tree)
    }
    return tree
  }

  private set(tree: Int32Array, physical: number, present: boolean): void {
    let node = this.capacity + physical
    tree[node] = present ? physical : -1
    while ((node >>= 1) > 0) tree[node] = Math.max(tree[node * 2]!, tree[node * 2 + 1]!)
  }

  private find(tree: Int32Array, node: number, start: number, end: number, lower: number, upper: number): number {
    if (tree[node]! < 0 || end <= lower || start >= upper) return -1
    if (lower <= start && end <= upper) return tree[node]!
    const middle = (start + end) >> 1
    const right = this.find(tree, node * 2 + 1, middle, end, lower, upper)
    return right >= 0 ? right : this.find(tree, node * 2, start, middle, lower, upper)
  }
}

/** Plain arrays remain supported for fixtures and one-shot parsing. */
export function lastRow(lines: readonly string[], predicate: Predicate, before = lines.length): number {
  const index = indexes.get(lines)
  if (index) return index.last(predicate, before)
  for (let row = Math.min(before, lines.length) - 1; row >= 0; row--) if (predicate(lines[row] ?? '')) return row
  return -1
}

export function nonemptyRows(lines: readonly string[], after: number): number[] {
  const rows: number[] = []
  for (let row = lastRow(lines, nonemptyLine); row > after; row = lastRow(lines, nonemptyLine, row)) rows.push(row)
  return rows.reverse()
}
