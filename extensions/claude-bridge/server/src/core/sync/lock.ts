const syncQueues = new Map<string, Promise<unknown>>()

/** Serialize writes and restores of the same archive without blocking other chats. */
export function withArchiveLock<T>(dir: string, operation: () => Promise<T>): Promise<T> {
  return runQueued(`archive:${process.platform === 'win32' ? dir.toLowerCase() : dir}`, operation)
}

async function runQueued<T>(key: string, operation: () => Promise<T> | T): Promise<T> {
  const previous = syncQueues.get(key)?.catch(() => undefined) ?? Promise.resolve()
  const current = previous.then(operation)
  syncQueues.set(key, current)
  try {
    return await current
  } finally {
    if (syncQueues.get(key) === current) syncQueues.delete(key)
  }
}

/** One at a time for the published files of a token: an upload of either scope,
 *  a removal, or a session copying the snapshot it starts with. */
export function withSyncSnapshotLock<T>(tokenHash: string, operation: () => Promise<T> | T): Promise<T> {
  return runQueued(`token:${tokenHash}`, operation)
}
