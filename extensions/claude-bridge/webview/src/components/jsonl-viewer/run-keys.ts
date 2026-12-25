/** Keys of the containers that join a run of answers, stable while the mounted
 *  window slides over the run. A key taken from the first mounted row changed
 *  with every slide: the whole run was made anew, its rows lost their measured
 *  heights and the text being read jumped by several rows (BR-16). */
export class RunKeys {
  private last = new Map<string, string>()

  /** One render: call the result for each run in order. A run keeps its key
   *  while any row it was drawn with is still in it. */
  next(): (rows: readonly string[]) => string {
    const last = this.last
    const drawn = (this.last = new Map<string, string>())
    const used = new Set<string>()
    return (rows) => {
      let key = rows.map((row) => last.get(row)).find((kept) => kept !== undefined && !used.has(kept))
      if (key === undefined) {
        key = `asst-run-${rows[0]}`
        while (used.has(key)) key += '+'
      }
      used.add(key)
      for (const row of rows) drawn.set(row, key)
      return key
    }
  }
}
