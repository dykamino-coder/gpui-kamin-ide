interface IssuedNode {
  id: string
  at: string
  previous?: IssuedNode
  next?: IssuedNode
}

/** Oldest issuance first. Removing a body is O(1); a normal issuance appends
 * in O(1), without copying the retained history even after a clock adjustment. */
export class McpTaskIssuedIndex {
  private nodes = new Map<string, IssuedNode>()
  private first?: IssuedNode
  private last?: IssuedNode

  has(id: string): boolean {
    return this.nodes.has(id)
  }
  delete(id: string): void {
    const node = this.nodes.get(id)
    if (!node) return
    if (node.previous) node.previous.next = node.next
    else this.first = node.next
    if (node.next) node.next.previous = node.previous
    else this.last = node.previous
    this.nodes.delete(id)
  }
  private insert(id: string, at: string, previous?: IssuedNode, next?: IssuedNode): void {
    const node: IssuedNode = { id, at, previous, next }
    if (previous) previous.next = node
    else this.first = node
    if (next) next.previous = node
    else this.last = node
    this.nodes.set(id, node)
  }
  set(id: string, at: string): void {
    if (this.has(id)) return
    let previous = this.last
    while (previous && previous.at.localeCompare(at) > 0) previous = previous.previous
    this.insert(id, at, previous, previous ? previous.next : this.first)
  }
  /** Cold load sorts once. Retried reads merge into the existing order in a
   * single traversal, rather than sorting or copying that order per record. */
  restore(entries: [string, string][]): void {
    if (!entries.length) return
    entries.sort((a, b) => a[1].localeCompare(b[1]))
    let next = this.first
    for (const [id, at] of entries) {
      if (this.has(id)) continue
      while (next && next.at.localeCompare(at) <= 0) next = next.next
      this.insert(id, at, next ? next.previous : this.last, next)
    }
  }
  *keys(): IterableIterator<string> {
    let node = this.first
    while (node) {
      // Reclamation removes the yielded node before requesting the next one.
      const next = node.next
      yield node.id
      node = next
    }
  }
}
