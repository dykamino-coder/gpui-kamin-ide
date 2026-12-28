// The files of the project by path, in the order they were found. Quick Open and findFiles
// show equal hits in that order.
import type { IndexedFile } from "./file-index.js"

const folderOf = (rel: string): string => rel.slice(0, Math.max(rel.lastIndexOf("/"), 0))

export class IndexRows {
  /** The rows as a list. Null after a deletion, until someone reads it. */
  private list: IndexedFile[] | null = []
  /** Null until the first change: a project without changes needs only the list. */
  private rows: Map<string, IndexedFile> | null = null
  /** How many files and folders each folder holds itself. */
  private readonly folders = new Map<string, number>()

  replace(list: IndexedFile[]): void {
    this.list = list
    this.rows = null
    this.folders.clear()
  }

  /** New and changed files show in a list that was handed out. A deletion makes a new list. */
  all(): readonly IndexedFile[] {
    return this.list ??= Array.from(this.byRel().values())
  }

  byRel(): ReadonlyMap<string, IndexedFile> { return this.map() }

  isFolder(rel: string): boolean {
    this.map()
    return this.folders.has(rel)
  }

  set(file: IndexedFile): void {
    const row = this.map().get(file.rel)
    if (row) {
      Object.assign(row, file)
      return
    }
    this.map().set(file.rel, file)
    this.hold(folderOf(file.rel), 1)
    this.list?.push(file)
  }

  delete(rel: string): void {
    if (!this.map().delete(rel)) return
    this.list = null
    for (let dir = folderOf(rel); dir; dir = folderOf(dir)) {
      const left = (this.folders.get(dir) ?? 0) - 1
      if (left > 0) {
        this.folders.set(dir, left)
        return
      }
      this.folders.delete(dir)
    }
  }

  private map(): Map<string, IndexedFile> {
    if (this.rows) return this.rows
    const rows = new Map<string, IndexedFile>()
    // A walk gives the files of a folder one after another.
    let folder = ""
    let count = 0
    for (const file of this.list ?? []) {
      rows.set(file.rel, file)
      const next = folderOf(file.rel)
      if (next !== folder) {
        this.hold(folder, count)
        folder = next
        count = 0
      }
      count++
    }
    this.hold(folder, count)
    return this.rows = rows
  }

  private hold(folder: string, count: number): void {
    let more = count
    for (let dir = folder; dir && more; dir = folderOf(dir)) {
      const held = this.folders.get(dir) ?? 0
      this.folders.set(dir, held + more)
      if (held) return // the folders above hold this one already
      more = 1
    }
  }
}
