// Watches one folder of skills, commands and agents, as Claude Code does itself. The system
// reports each change: nothing is read while nothing changes. The folder may not exist yet.
import fs from 'node:fs'
import path from 'node:path'
import { skipComponentDirectory } from '../sync/component-resources'

const FOLDERS = ['skills', 'commands', 'agents']
/** A checkout or a copy is one change: it is told after this pause, or at the latest after LONGEST_MS. */
const QUIET_MS = 300
const LONGEST_MS = 3000
/** Beyond this many files a folder is not compared: every event counts as a change. */
const MOST_FILES = 4096

/** Linux watches a folder alone, so each one inside is watched too. Elsewhere one watch takes a
 *  tree. It lies on these three folders only: a watch of the whole project would hear every file
 *  a build writes, and `.claude` can hold whole working copies. */
const TREES = process.platform !== 'linux'

type Hears = (name: string) => boolean
interface Point { id: string; hears: Hears; watcher: fs.FSWatcher }

const everything: Hears = (name) => !name.split(/[\\/]/).some(skipComponentDirectory)

export class FolderWatch {
  private readonly points = new Map<string, Point>()
  /** Folders whose watch failed: not again until another folder is there. */
  private readonly failed = new Map<string, string>()
  private readonly opened = Date.now()
  private timer: ReturnType<typeof setTimeout> | undefined
  private since: number | undefined
  /** What was there at the last change that was told. */
  private told: string | undefined
  private work: Promise<void>
  private closed = false
  /** Watches opened so far. */
  private openings = 0

  /** `inside`: where the three folders are in `base`, or '' for `base` itself. */
  constructor(private readonly base: string, private readonly inside: string, private readonly changed: () => void) {
    this.work = this.look().then(({ files, newest }) => {
      // Between the opening and the first look a file may have come that no watch saw.
      if (newest >= this.opened) this.noticed()
      else this.told = files
    })
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    for (const { watcher } of this.points.values()) watcher.close()
    this.points.clear()
  }

  private noticed(): void {
    if (this.closed) return
    const now = Date.now()
    this.since ??= now
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.work = this.work.then(() => this.settle())
    }, Math.max(0, Math.min(QUIET_MS, this.since + LONGEST_MS - now)))
    this.timer.unref?.()
  }

  private async settle(): Promise<void> {
    const before = this.openings
    const { files } = await this.look()
    if (this.closed) return
    // A folder that has just appeared was not heard while it was being filled: it may not be complete.
    if (this.openings !== before && Date.now() - (this.since ?? 0) < LONGEST_MS) return this.noticed()
    this.since = undefined
    if (files !== undefined && files === this.told) return
    this.told = files
    this.changed()
  }

  /** Watches what is there now, and reads its names, sizes and times. */
  private async look(): Promise<{ files: string | undefined; newest: number }> {
    const kept = new Map<string, Hears>()
    const files: string[] = []
    let newest = 0
    const root = path.join(this.base, this.inside)

    const watch = async (dir: string, hears: Hears, tree = false): Promise<boolean> => {
      const stat = await fs.promises.stat(dir, { bigint: true }).catch(() => undefined)
      if (!stat?.isDirectory() || this.closed) return false
      newest = Math.max(newest, Number(stat.ctimeMs))
      // A linked file can lie in a folder that is watched for something else.
      const other = kept.get(dir)
      const both: Hears = other ? (name) => other(name) || hears(name) : hears
      kept.set(dir, both)
      this.point(dir, `${stat.dev}:${stat.ino}`, both, tree)
      return true
    }
    /** `links`: a component linked into place is followed, as in the upload. */
    const read = async (dir: string, links: boolean): Promise<void> => {
      if (!TREES && !await watch(dir, everything)) return
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (files.length > MOST_FILES || skipComponentDirectory(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await read(full, false)
          continue
        }
        const linked = entry.isSymbolicLink()
        if (linked && !links) continue
        const real = linked ? await fs.promises.realpath(full).catch(() => undefined) : full
        const stat = real && await fs.promises.stat(real).catch(() => undefined)
        if (!stat) continue
        if (linked && stat.isDirectory()) {
          if (TREES) await watch(real, everything, true)
          await read(real, false)
        } else if (stat.isFile()) {
          if (linked) await watch(path.dirname(real), (name) => name === path.basename(real))
          newest = Math.max(newest, stat.ctimeMs)
          files.push(`${full}\0${stat.size}\0${stat.mtimeMs}`)
        }
      }
    }

    const ours: Hears = (name) => FOLDERS.includes(name)
    if (!await watch(this.base, this.inside ? (name) => name === this.inside : ours)) {
      await watch(path.dirname(this.base), (name) => name === path.basename(this.base))
    } else if (!this.inside || await watch(root, ours)) {
      for (const folder of FOLDERS) {
        const dir = path.join(root, folder)
        if (TREES && !await watch(dir, everything, true)) continue
        await read(dir, true)
      }
    }
    for (const [dir, point] of this.points) if (!kept.has(dir)) this.drop(dir, point)
    return { files: files.length > MOST_FILES ? undefined : files.sort().join('\n'), newest }
  }

  private drop(dir: string, point: Point): void {
    point.watcher.close()
    if (this.points.get(dir) === point) this.points.delete(dir)
  }

  /** One watch for each folder. Another folder of the same name needs a new one. */
  private point(dir: string, id: string, hears: Hears, recursive: boolean): void {
    const known = this.points.get(dir)
    if (known?.id === id) {
      known.hears = hears
      return
    }
    if (known) this.drop(dir, known)
    if (this.failed.get(dir) === id) return
    const lost = (error: unknown): void => {
      this.failed.set(dir, id)
      console.warn(`[components] No watch on ${dir}: ${error instanceof Error ? error.message : String(error)}`)
    }
    try {
      const point: Point = { id, hears, watcher: fs.watch(dir, { recursive, persistent: false }) }
      this.points.set(dir, point)
      this.openings++
      point.watcher.on('change', (_kind, heard) => {
        const name = heard === null ? undefined : String(heard)
        // Windows names a deleted folder by its whole path, again and again until the watch closes.
        const gone = name !== undefined && path.isAbsolute(name)
        if (gone) this.drop(dir, point)
        // No name: the system lost events. The folder's own name: it was moved or deleted.
        if (gone || name === undefined || name === path.basename(dir) || point.hears(name)) this.noticed()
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
