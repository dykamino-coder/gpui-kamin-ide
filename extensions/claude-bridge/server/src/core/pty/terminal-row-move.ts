/** Move provenance with xterm's retained lines; exposed/clipped rows prove nothing. */
export function moveRowProof(
  proof: Iterable<number> & { clear(): void; add(row: number): unknown },
  start: number,
  end: number,
  delta: number,
): void {
  const before = [...proof]
  proof.clear()
  for (const row of before) {
    if (row < start || row > end) proof.add(row)
    else if (row + delta >= start && row + delta <= end) proof.add(row + delta)
  }
}

export function moveRowCache<T>(rows: T[], start: number, end: number, delta: number, blank: T): void {
  const first = delta > 0 ? end : start
  const last = delta > 0 ? start : end
  const step = delta > 0 ? -1 : 1
  for (let row = first; step > 0 ? row <= last : row >= last; row += step) {
    const source = row - delta
    rows[row] = source >= start && source <= end ? rows[source]! : blank
  }
}
