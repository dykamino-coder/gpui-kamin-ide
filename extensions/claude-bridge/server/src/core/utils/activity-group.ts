import { watchActivity, type ActivityWatch } from './file-activity'

/** A changing set of journal directories, owned by one reader. */
export class ActivityGroup {
  private watches = new Map<string, ActivityWatch>()
  private stopped = false
  constructor(private run: () => Promise<void>) {}
  sync(dirs: readonly (string | null)[]): void {
    if (this.stopped) return
    const wanted = new Set(dirs.filter((dir): dir is string => !!dir))
    for (const [dir, watch] of this.watches)
      if (!wanted.has(dir)) {
        watch.clear()
        this.watches.delete(dir)
      }
    for (const dir of wanted)
      if (!this.watches.has(dir)) {
        this.watches.set(
          dir,
          watchActivity(dir, () => void this.run(), this.run),
        )
      }
  }
  clear(): void {
    this.stopped = true
    for (const watch of this.watches.values()) watch.clear()
    this.watches.clear()
  }
}
