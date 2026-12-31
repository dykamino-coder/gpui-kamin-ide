// Parent-before-child ordering when the keys alone do not settle the order.
export function parentOrder<T extends { parentUuid?: string | null | undefined }>(
  entries: T[], keys: Float64Array, idxByUuid: Map<string, number>,
): { out: T[]; cycle: boolean } {
  const n = entries.length
  // Ready-set = a min-heap of indegree-0 indices ordered by (key, arrival).
  const heap: number[] = []
  const less = (a: number, b: number): boolean => {
    const ka = keys[a]!, kb = keys[b]!
    return ka !== kb ? ka < kb : a < b // arrival-index tie-break = stable
  }
  const up = (from: number): void => {
    let i = from
    while (i > 0) {
      const par = (i - 1) >> 1
      if (less(heap[i]!, heap[par]!)) { const t = heap[i]!; heap[i] = heap[par]!; heap[par] = t; i = par } else break
    }
  }
  const push = (x: number): void => { heap.push(x); up(heap.length - 1) }
  const pop = (): number => {
    const top = heap[0]!
    const last = heap.pop()!
    if (heap.length) {
      heap[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1, r = 2 * i + 2
        let m = i
        if (l < heap.length && less(heap[l]!, heap[m]!)) m = l
        if (r < heap.length && less(heap[r]!, heap[m]!)) m = r
        if (m === i) break
        const t = heap[i]!; heap[i] = heap[m]!; heap[m] = t; i = m
      }
    }
    return top
  }

  // A transcript row has at most one parent. Link siblings by index instead
  // of allocating an array for every row, including all the leaves.
  const firstChild = new Int32Array(n).fill(-1)
  const sibling = new Int32Array(n).fill(-1)
  for (let i = 0; i < n; i++) {
    const p = entries[i]!.parentUuid
    const parent = p ? idxByUuid.get(p) : undefined
    if (parent === undefined || parent === i) push(i)
    else {
      sibling[i] = firstChild[parent]!
      firstChild[parent] = i
    }
  }

  const out: T[] = []
  while (heap.length) {
    const i = pop()
    out.push(entries[i]!)
    for (let c = firstChild[i]!; c !== -1; c = sibling[c]!) push(c)
  }

  // Safety net: a cycle or a parent-that-points-forward-and-loops would leave
  // entries unemitted (measured chain gaps = 0, so this ~never fires). Append
  // them in (key, arrival) order rather than dropping anything.
  if (out.length < n) {
    const seen = new Set(out)
    const rest: number[] = []
    for (let i = 0; i < n; i++) if (!seen.has(entries[i]!)) rest.push(i)
    rest.sort((a, b) => (less(a, b) ? -1 : 1)) // same (key, arrival) order as the heap
    for (const i of rest) out.push(entries[i]!)
    return { out, cycle: true }
  }
  return { out, cycle: false }
}
