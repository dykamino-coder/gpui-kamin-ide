/** Retain the parent of overlapping assistant rows as the render window moves.
 * Keying a run by its first row remounts every retained child on each prepend.
 * Only the current window's row keys are retained, never entries or vnodes.
 */
export class WindowRunKeys {
  private previous = new Map<string, string>()
  private sequence = 0

  assign(runs: readonly (readonly string[])[]): string[] {
    const next = new Map<string, string>()
    const used = new Set<string>()
    const keys = runs.map(rows => {
      const retained = rows.map(row => this.previous.get(row)).find(key => key && !used.has(key))
      const key = retained ?? `assistant-window-run-${++this.sequence}`
      used.add(key)
      for (const row of rows) next.set(row, key)
      return key
    })
    this.previous = next
    return keys
  }
}
