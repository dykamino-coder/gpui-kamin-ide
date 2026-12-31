// The system's watches under one FolderWatch, which says what it needs with every look.
import fs from 'node:fs'
import path from 'node:path'
import { skipComponentDirectory } from '../sync/component-resources'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** What counts in a folder: these names, or everything in it. */
export type Names = string[] | 'all'

export interface WatchPoints {
  /** Watches opened so far: more of them after a look means that the look may have missed something. */
  readonly openings: number
  /** A linked folder is watched only after it was read. */
  readonly late: boolean
  /** Settles when the folder is watched, or never will be. */
  readonly ready: Promise<void>
  /** A folder on the way to the components, or one of theirs. `id` differs for another folder of the same name. */
  folder(dir: string, id: string, names: Names, tree: boolean): void
  /** Where a component that is linked into place really is. */
  linked(dir: string, id: string, names: Names): void
  /** The look is over: what it did not name is let go. */
  looked(): Promise<void>
  close(): void
}

/** Linux watches a folder alone, so each one inside is watched too. macOS takes a tree. */
export const TREES = process.platform !== 'linux'

const hears = (names: Names, name: string): boolean =>
  names === 'all' ? !name.split(/[\\/]/).some(skipComponentDirectory) : names.includes(name)

interface Point { id: string; names: Names; watcher: fs.FSWatcher }

/** One `fs.watch` for each folder. The tree of a whole project is never taken: it would hear every
 *  file a build writes, and `.claude` can hold whole working copies. Not for Windows, where a
 *  watched folder keeps the folders above it from being renamed. */
export class SystemPoints implements WatchPoints {
  openings = 0
  readonly late = false
  readonly ready = Promise.resolve()
  private readonly points = new Map<string, Point>()
  /** Folders whose watch failed: not again until another folder is there. */
  private readonly failed = new Map<string, string>()
  private kept = new Map<string, Names>()

  constructor(private readonly noticed: () => void) {}

  close(): void {
    for (const { watcher } of this.points.values()) watcher.close()
    this.points.clear()
  }

  linked(dir: string, id: string, names: Names): void {
    this.folder(dir, id, names, names === 'all' && TREES)
  }

  async looked(): Promise<void> {
    for (const [dir, point] of this.points) if (!this.kept.has(dir)) this.drop(dir, point)
    this.kept = new Map()
  }

  private drop(dir: string, point: Point): void {
    point.watcher.close()
    if (this.points.get(dir) === point) this.points.delete(dir)
  }

  folder(dir: string, id: string, wanted: Names, recursive: boolean): void {
    // A linked file can lie in a folder that is watched for something else.
    const other = this.kept.get(dir)
    const names = !other ? wanted : other === 'all' || wanted === 'all' ? 'all' : [...other, ...wanted]
    this.kept.set(dir, names)
    const known = this.points.get(dir)
    if (known?.id === id) {
      known.names = names
      return
    }
    if (known) this.drop(dir, known)
    if (this.failed.get(dir) === id) return
    const lost = (error: unknown): void => {
      this.failed.set(dir, id)
      console.warn(`[components] No watch on ${dir}: ${errorText(error)}`)
    }
    try {
      const point: Point = { id, names, watcher: fs.watch(dir, { recursive, persistent: false }) }
      this.points.set(dir, point)
      this.openings++
      point.watcher.on('change', (_kind, heard) => {
        const name = heard === null ? undefined : String(heard)
        // No name: the system lost events. The folder's own name: it was moved or deleted.
        if (name === undefined || name === path.basename(dir) || hears(point.names, name)) this.noticed()
      })
      point.watcher.on('error', (error) => {
        if (this.points.get(dir) !== point) return
        this.drop(dir, point)
        // A deleted folder ends its watch with an error too.
        if (fs.existsSync(dir)) lost(error)
        this.noticed()
      })
    } catch (error) {
      lost(error)
    }
  }
}
