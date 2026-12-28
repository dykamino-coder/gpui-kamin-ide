// Client of `kamin-search --watch` (crates/search/src/watch.rs): one process for this one holds a
// watch on each root and tells what changed there, without what was asked to be left out. It
// starts with the first watch and ends with the last one, or with this process.
import { spawn, type ChildProcess } from 'node:child_process'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { findWarmSearch } from './search-binary'

export interface TreeWanted {
  /** Paths in the root, '' for all of it. */
  names: string[]
  /** Folders and files that are not reported, nor what is in them: by name, by name in any case,
   *  by how the name begins in any case. */
  skip?: string[]
  skipAnyCase?: string[]
  skipStart?: string[]
  /** `changed` brings the paths. */
  list?: boolean
}

export type TreeSaid =
  /** Nothing is missed from now on. It comes again after the process had to be started anew: something may have been. */
  | { event: 'ready' }
  /** `kinds` has a letter for each path: `r` for one that came, went or was renamed, `c` for a changed one. */
  | { event: 'changed'; kinds?: string; paths?: string[] }
  /** The system dropped events: anything may have changed. */
  | { event: 'lost' }
  /** The watch is over. */
  | { event: 'failed'; why: string }

type Heard = (said: TreeSaid) => void
export interface TreeWatch {
  /** Other names for the same root. `ready` answers. */
  ask(names: string[]): void
  close(): void
}

const DEATHS_ALLOWED = 3
const DEATH_WINDOW_MS = 60_000

export class TreeWatcher {
  private child: ChildProcess | null = null
  private readonly watches = new Map<number, { root: string; wanted: TreeWanted; heard: Heard }>()
  private nextId = 1
  private deaths: number[] = []

  constructor(private readonly binary: string, private readonly args: string[] = ['--watch']) {}

  watch(root: string, wanted: TreeWanted, heard: Heard): TreeWatch {
    const id = this.nextId++
    const watch = { root, wanted, heard }
    this.watches.set(id, watch)
    this.send(id)
    return {
      ask: (next) => {
        if (!this.watches.has(id)) return
        watch.wanted = { ...watch.wanted, names: next }
        this.send(id)
      },
      close: () => {
        if (!this.watches.delete(id)) return
        if (this.watches.size) this.child?.stdin?.write(`${JSON.stringify({ unwatch: id })}\n`)
        else this.end()
      },
    }
  }

  /** The process, for the tests. */
  get process(): ChildProcess | null { return this.child }

  private send(id: number): void {
    const { root, wanted } = this.watches.get(id)!
    this.child ??= this.start()
    this.child.stdin?.write(`${JSON.stringify({ watch: id, root, ...wanted })}\n`)
  }

  /** It ends when its input does. */
  private end(): void {
    const child = this.child
    this.child = null
    child?.stdin?.end()
  }

  private start(): ChildProcess {
    // Its own folder, not the project: Windows keeps the current folder of a process.
    const child = spawn(resolve(this.binary), this.args, {
      cwd: dirname(process.execPath), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true,
    })
    let over = false
    const ended = (why: string): void => {
      if (over || this.child !== child) return
      over = true
      this.child = null
      this.again(why)
    }
    child.on('error', (error) => { ended(error.message) })
    child.on('close', (code) => { ended(`the watching process ended (${String(code)})`) })
    child.stdin.on('error', () => { /* 'close' follows */ })
    createInterface({ input: child.stdout }).on('line', (line) => {
      if (this.child !== child) return
      const { watch: id, ...said } = JSON.parse(line) as { watch: number } & TreeSaid
      const watch = this.watches.get(id)
      if (said.event === 'failed') this.watches.delete(id)
      watch?.heard(said)
      if (!this.watches.size) this.end()
    })
    // The host's lifetime must not depend on this helper.
    child.unref()
    for (const pipe of [child.stdin, child.stdout] as unknown as { unref?: () => void }[]) pipe.unref?.()
    return child
  }

  private again(why: string): void {
    const now = Date.now()
    this.deaths = [...this.deaths.filter((at) => now - at < DEATH_WINDOW_MS), now]
    if (this.deaths.length < DEATHS_ALLOWED) {
      for (const id of this.watches.keys()) this.send(id)
      return
    }
    const watches = [...this.watches.values()]
    this.watches.clear()
    for (const { heard } of watches) heard({ event: 'failed', why })
  }
}

let shared: TreeWatcher | null | undefined
/** This process's watcher, or null when the program does not come with one. */
export function treeWatcher(): TreeWatcher | null {
  if (shared === undefined) {
    const binary = findWarmSearch()
    shared = binary ? new TreeWatcher(binary) : null
  }
  return shared
}
