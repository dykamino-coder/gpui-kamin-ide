export interface JsonlFileInfo {
  path: string
  isSubagent: boolean
  parentSessionId: string | null
  skipCache?: boolean
}

interface Signature {
  signature: string
  attribution: string
  attributionVersion: string
}

const unchanged = new Map<string, Signature>()
const LIMIT = 2048

export const sweepCache = {
  get(path: string) {
    return unchanged.get(path)
  },

  forget(path: string) {
    unchanged.delete(path)
  },

  remember(info: JsonlFileInfo, entry: Signature) {
    unchanged.delete(info.path)
    if (info.skipCache) return
    unchanged.set(info.path, entry)
    if (unchanged.size > LIMIT) unchanged.delete(unchanged.keys().next().value!)
  },

  prioritize(stated: Array<{ info: JsonlFileInfo; mtimeMs: number }>) {
    stated.sort((a, b) => Number(a.info.isSubagent) - Number(b.info.isSubagent) || b.mtimeMs - a.mtimeMs)
    // Admitting the entire scan in order would evict every cached signature
    // on the next pass as soon as the directory has one more file than fits.
    return stated.map(({ info }, index) => {
      info.skipCache = index >= LIMIT
      if (info.skipCache) unchanged.delete(info.path)
      return info
    })
  },
}
