/** Live barriers fail as soon as any writer refuses. Actual shutdown keeps
 * draining independent writers until the supervisor's shared deadline. */
export async function confirmWrites(writes: Promise<boolean>[], closing = false): Promise<boolean> {
  if (closing) {
    const results = await Promise.allSettled(writes)
    return results.every(result => result.status === "fulfilled" && result.value)
  }
  try {
    await Promise.all(writes.map(async write => {
      if (!await write) throw new Error("Write unconfirmed")
    }))
    return true
  } catch { return false }
}

// One completion boundary per process. Writers still run concurrently across
// independent files. A write admitted while another drain is waiting requires
// a new pass, even if its own queue was empty on the first pass.
let revision = 0
let failures = 0
let sealed = false
const producers = new Set<Promise<unknown>>()

export function beginWrite(): void {
  if (sealed) throw new Error("Storage has closed")
  revision++
}

/** Include work that only produces a store mutation after awaiting a relay.
 * Keep each outcome: a later successful update cannot mask a refused one. */
export function trackWrite<T>(start: () => Promise<T>): Promise<T> {
  beginWrite()
  const work = start()
  producers.add(work)
  void work.then(() => { producers.delete(work) }, () => {
    failures++
    producers.delete(work)
  })
  return work
}

/** A live save covers what was written before it, and the store mutations of the
 * producers it has waited for: one more pass. Later writes are not its business,
 * or it would never end while chats wake up. Only a closing process waits for silence. */
export async function drainWrites(start: () => Promise<boolean>[], closing = false, final = false): Promise<boolean> {
  const refused = failures
  let saved = true
  let pass: number
  let again = true
  do {
    pass = revision
    const pending = [...producers].map(async work => { await work; return true })
    if (!await confirmWrites([...pending, ...start()], closing) || failures !== refused) {
      if (!closing) return false
      saved = false
    }
    if (!closing) {
      if (!again || !pending.length) break
      again = false
    }
  } while (revision !== pass)
  // Seal in this same microtask, before returning the final RPC answer.
  if (final) sealed = true
  return saved
}
