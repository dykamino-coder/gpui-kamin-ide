import type { PtySession } from '../types/pty'
import { CATALOG_MAX_BYTES } from '@kamin/bridge-contracts/component-limits'

interface Resources {
  files: Map<string, string>
  sourcePaths: Map<string, string>
}

/** Only issued file data must survive catalog eviction. Keep the two maps,
 * never the full descriptions, arguments or diagnostics of old versions. */
export class ComponentResources {
  private readonly issued = new WeakMap<PtySession, { entries: Set<Resources>; latest: Resources }>()
  private readonly records = new WeakMap<Resources, Resources & { bytes: number }>()
  private readonly live = new Set<{ ref: WeakRef<Resources>; bytes: number }>()
  private allocated = 0
  private sweepAt = 128

  constructor(private readonly budget = 12 * CATALOG_MAX_BYTES) {}

  size(snapshot: Resources): number {
    return this.records.get(snapshot)?.bytes ?? 0
  }

  admit(snapshot: Resources, bytes: number): void {
    const { files, sourcePaths } = snapshot
    if (!files.size || this.records.has(snapshot)) return
    // Text alone undercounts small/empty resources. Include both path strings
    // and an allowance for the map entries, even for a zero-byte file.
    for (const uri of files.keys()) {
      bytes += 256 + Buffer.byteLength(uri) + Buffer.byteLength(sourcePaths.get(uri) ?? '')
    }
    if (this.live.size >= this.sweepAt || this.allocated + bytes > this.budget) {
      for (const entry of this.live) {
        if (entry.ref.deref()) continue
        this.live.delete(entry)
        this.allocated -= entry.bytes
      }
      this.sweepAt = Math.max(128, this.live.size * 2)
    }
    if (this.allocated + bytes > this.budget) {
      throw new Error('Component resource budget exceeded; close inactive sessions')
    }
    const record = { files, sourcePaths, bytes }
    this.records.set(snapshot, record)
    this.live.add({ ref: new WeakRef(record), bytes })
    this.allocated += bytes
  }

  retain<T extends Resources>(session: PtySession, snapshot: T): T {
    const entry = this.records.get(snapshot)
    if (!entry) return snapshot
    const history = this.issued.get(session)
    if (history) {
      history.entries.add(entry)
      history.latest = entry
    } else {
      this.issued.set(session, { entries: new Set([entry]), latest: entry })
    }
    return snapshot
  }

  lookup(session: PtySession, uri: string) {
    if (!/^bridge-component:\/\/[\w-]+\/(?!.*(?:^|\/)\.\.?(?:\/|$))[^?#]+$/.test(uri)) {
      throw new Error('Invalid component URI')
    }
    const history = this.issued.get(session)
    if (history) {
      const current = history.latest
      const text = current.files.get(uri)
      if (text !== undefined) return { text, source: current.sourcePaths.get(uri) }
      for (const previous of history.entries) {
        if (previous === current) continue
        const text = previous.files.get(uri)
        if (text !== undefined) return { text, source: previous.sourcePaths.get(uri) }
      }
    }
    throw new Error('Unknown or expired component URI for this session; discover skills again')
  }
}
