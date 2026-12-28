// Watches one folder of skills, commands and agents, as Claude Code does itself. The system
// reports each change: nothing is read while nothing changes. The folder may not exist yet.
import fs from 'node:fs'
import path from 'node:path'
import { skipComponentDirectory } from '../sync/component-resources'
import { TreePoints } from './tree-points'
import type { TreeWatcher } from '../../tree-watcher'
import { SystemPoints, TREES, type Names, type WatchPoints } from './watch-points'

const FOLDERS = ['skills', 'commands', 'agents']
/** A checkout or a copy is one change: it is told after this pause, or at the latest after LONGEST_MS. */
const QUIET_MS = 300
const LONGEST_MS = 3000
/** Beyond this many files a folder is not compared: every event counts as a change. */
const MOST_FILES = 4096

export class FolderWatch {
  private readonly points: WatchPoints
  private readonly opened = Date.now()
  private timer: ReturnType<typeof setTimeout> | undefined
  private since: number | undefined
  /** What was there at the last change that was told. */
  private told: string | undefined
  private work: Promise<void>
  private closed = false

  /** `inside`: where the three folders are in `base`, or '' for `base` itself.
   *  `trees`: watches the whole of `base` from outside; without it the system's own watches do. */
  constructor(
    private readonly base: string, private readonly inside: string, private readonly changed: () => void,
    trees?: Pick<TreeWatcher, 'watch'>,
  ) {
    const noticed = (): void => { this.noticed() }
    this.points = trees
      ? new TreePoints(trees, base, FOLDERS.map((folder) => path.join(inside, folder)), noticed)
      : new SystemPoints(noticed)
    this.work = this.first()
  }

  private async first(): Promise<void> {
    await this.points.ready
    const before = this.points.openings
    const { files, newest } = await this.look()
    // Between the opening and the first look a file may have come that no watch saw.
    if (newest < this.opened) this.told = files
    if (newest >= this.opened || (this.points.late && this.points.openings !== before)) this.noticed()
  }

  close(): void {
    this.closed = true
    clearTimeout(this.timer)
    this.points.close()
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
    const before = this.points.openings
    const { files } = await this.look()
    if (this.closed) return
    // A folder that has just appeared was not heard while it was being filled: it may not be complete.
    if (this.points.openings !== before && Date.now() - (this.since ?? 0) < LONGEST_MS) return this.noticed()
    this.since = undefined
    if (files !== undefined && files === this.told) return
    this.told = files
    this.changed()
  }

  /** Watches what is there now, and reads its names, sizes and times. */
  private async look(): Promise<{ files: string | undefined; newest: number }> {
    const files: string[] = []
    let newest = 0
    const root = path.join(this.base, this.inside)

    const there = async (dir: string): Promise<string | undefined> => {
      const stat = await fs.promises.stat(dir, { bigint: true }).catch(() => undefined)
      if (!stat?.isDirectory() || this.closed) return undefined
      newest = Math.max(newest, Number(stat.ctimeMs))
      return `${stat.dev}:${stat.ino}`
    }
    const watch = async (dir: string, names: Names, tree = false): Promise<boolean> => {
      const id = await there(dir)
      if (id) this.points.folder(dir, id, names, tree)
      return id !== undefined
    }
    const linked = async (dir: string, names: Names): Promise<void> => {
      const id = await there(dir)
      if (id) this.points.linked(dir, id, names)
    }
    /** `links`: a component linked into place is followed, as in the upload. */
    const read = async (dir: string, links: boolean): Promise<void> => {
      if (!TREES && !await watch(dir, 'all')) return
      for (const entry of await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (files.length > MOST_FILES || skipComponentDirectory(entry.name)) continue
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          await read(full, false)
          continue
        }
        const link = entry.isSymbolicLink()
        if (link && !links) continue
        const real = link ? await fs.promises.realpath(full).catch(() => undefined) : full
        const stat = real && await fs.promises.stat(real).catch(() => undefined)
        if (!stat) continue
        if (link && stat.isDirectory()) {
          await linked(real, 'all')
          await read(real, false)
        } else if (stat.isFile()) {
          if (link) await linked(path.dirname(real), [path.basename(real)])
          newest = Math.max(newest, stat.ctimeMs)
          files.push(`${full}\0${stat.size}\0${stat.mtimeMs}`)
        }
      }
    }

    if (!await watch(this.base, this.inside ? [this.inside] : FOLDERS)) {
      await watch(path.dirname(this.base), [path.basename(this.base)])
    } else if (!this.inside || await watch(root, FOLDERS)) {
      for (const folder of FOLDERS) {
        const dir = path.join(root, folder)
        if (TREES && !await watch(dir, 'all', true)) continue
        await read(dir, true)
      }
    }
    await this.points.looked()
    return { files: files.length > MOST_FILES ? undefined : files.sort().join('\n'), newest }
  }
}
