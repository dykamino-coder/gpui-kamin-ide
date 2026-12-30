/** The supervising kamin-host increments this on every replacement child. */
export function hostGeneration(): number {
  const value = Number.parseInt(process.env.KAMIN_EXTHOST_GENERATION ?? '0', 10)
  if (!Number.isSafeInteger(value) || value <= 0) return 0
  // The first parent starts at zero. A replacement sorts after every child
  // of the previous one, including across a backwards wall clock adjustment.
  const epoch = Number(process.env.KAMIN_PARENT_EPOCH ?? 0)
  const order = epoch * 2 ** 32 + value
  return Number.isSafeInteger(order) && epoch >= 0 ? order : value
}

const started = Date.now()

/** Orders what this process tells a page after what an earlier process told it. A host
 *  that nothing supervises (the web client) is ordered by the time it started: its own
 *  counters begin anew, and a page that stayed open holds the last numbers of the old one. */
export function hostOrder(): number {
  return process.env.KAMIN_EXTHOST_GENERATION === undefined ? started : hostGeneration()
}
