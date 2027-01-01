interface Timers {
  setTimeout(run: () => void, ms: number): unknown
  clearTimeout(timer: never): void
}

/** What `work` gives, or `late` once `ms` have passed: the work itself goes on,
 *  and nobody hears of its failure then. The server passes its counted `timers`. */
export async function within<T, L>(work: Promise<T>, ms: number, late: L, timers: Timers = globalThis): Promise<T | L> {
  let timer: unknown
  const end = new Promise<L>((resolve) => { timer = timers.setTimeout(() => resolve(late), ms) })
  try { return await Promise.race([work, end]) } finally { timers.clearTimeout(timer as never) }
}
