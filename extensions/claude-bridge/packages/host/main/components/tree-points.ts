// Windows: one watch on the project itself, held by another process. A watch on `.claude` or on
// a folder in it would keep the project and `.claude` from being renamed or deleted.
import fs from 'node:fs'
import path from 'node:path'
import type { TreeWatch, TreeWatcher } from '../../tree-watcher'
import { SKIPPED_DIRECTORIES } from '../sync/component-resources'
import type { Names, WatchPoints } from './watch-points'

interface Root {
  asked: string
  /** Settles with the answer to what was asked last. */
  known: Promise<void>
  answered?: () => void
  failed?: boolean
  watch?: TreeWatch
}

export class TreePoints implements WatchPoints {
  openings = 0
  readonly late = true
  readonly ready: Promise<void>
  private readonly roots = new Map<string, Root>()
  private links = new Map<string, Set<string>>()
  private closed = false

  /** `always`: paths in `base` that are watched whether they exist or not. */
  constructor(
    private readonly watcher: Pick<TreeWatcher, 'watch'>, private readonly base: string,
    private readonly always: string[], private readonly noticed: () => void,
  ) {
    this.ready = this.root(base, always)
  }

  close(): void {
    this.closed = true
    for (const { watch } of this.roots.values()) watch?.close()
    this.roots.clear()
  }

  /** The watch on the project covers it. */
  folder(): void {}

  linked(dir: string, _id: string, names: Names): void {
    const kept = this.links.get(dir) ?? new Set()
    for (const name of names === 'all' ? [''] : names) kept.add(name)
    this.links.set(dir, kept)
  }

  async looked(): Promise<void> {
    const links = this.links
    this.links = new Map()
    const real = links.size ? await fs.promises.realpath(this.base).catch(() => this.base) : this.base
    if (this.closed) return
    const wanted = new Map([[this.base, [...this.always]]])
    for (const [dir, names] of links) {
      // Inside the project no second watch: that one would hold it in place again.
      const inside = path.relative(real, dir)
      if (inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) wanted.set(dir, [...names])
      else wanted.get(this.base)!.push(...[...names].map((name) => path.join(inside, name)))
    }
    for (const [dir, { watch }] of this.roots) {
      if (wanted.has(dir)) continue
      watch?.close()
      this.roots.delete(dir)
    }
    await Promise.all([...wanted].map(([dir, names]) => this.root(dir, names)))
  }

  private root(dir: string, names: string[]): Promise<void> {
    const asked = JSON.stringify([...names].sort())
    const root = this.roots.get(dir) ?? { asked: '', known: Promise.resolve() } as Root
    if (root.asked === asked || root.failed) return root.known
    if (this.roots.size) this.openings++
    this.roots.set(dir, root)
    root.asked = asked
    root.known = new Promise((done) => { root.answered = done })
    if (root.watch) root.watch.ask(names)
    else root.watch = this.watcher.watch(dir, { names, skip: SKIPPED_DIRECTORIES }, (said) => {
      if (said.event === 'changed' || said.event === 'lost') return this.noticed()
      if (said.event === 'failed') {
        root.failed = true
        console.warn(`[components] No watch on ${dir}: ${said.why}`)
      } else if (!root.answered) this.noticed()
      root.answered?.()
      root.answered = undefined
    })
    return root.known
  }
}
