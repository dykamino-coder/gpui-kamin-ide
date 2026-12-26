export interface JsonlFileInfo {
  path: string
  isSubagent: boolean
  parentSessionId: string | null
}

interface Signature {
  signature: string
  attribution: string
  attributionVersion: string
}

/** What each transcript was when it was last found complete. Without an entry a
 *  file costs several queries and a write turn, so every transcript has one: a
 *  limit smaller than the history made each periodic check do that work again
 *  for all the files beyond it. */
const unchanged = new Map<string, Signature>()

export const sweepCache = {
  get(path: string) {
    return unchanged.get(path)
  },

  forget(path: string) {
    unchanged.delete(path)
  },

  remember(path: string, entry: Signature) {
    unchanged.set(path, entry)
  },

  /** The transcripts in the order to read them. Those that are gone from the
   *  disk leave the memory too. */
  queue(stated: Array<{ info: JsonlFileInfo; mtimeMs: number }>): JsonlFileInfo[] {
    stated.sort((a, b) => Number(a.info.isSubagent) - Number(b.info.isSubagent) || b.mtimeMs - a.mtimeMs)
    const files = stated.map(({ info }) => info)
    const present = new Set(files.map(({ path }) => path))
    for (const path of unchanged.keys()) if (!present.has(path)) unchanged.delete(path)
    return files
  },
}
