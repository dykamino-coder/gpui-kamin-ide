// What a unified log holds, kept beside it (`<log>.ids.db`): the uuid of every
// row with its place, the rows of each model message, the answers Bridge
// recovered. A start would read the whole log without it: 0.5 s for 100 MB.
//
// The log is the truth. The index knows how far it has followed the log, by
// the file's inode and the hash of the last line covered. A tail it lacks (a
// crash between the two writes, rows of an older Bridge version) is read on the
// next use; a log that was cut or replaced makes it start again.

import fs from 'node:fs'
import path from 'node:path'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { SqliteError } from 'better-sqlite3'
import { warnLog } from '../logging'
import { LongWork } from '../utils/long-work'
import {
  lineStart,
  markOf,
  markOfLine,
  readRange,
  recoveredIn,
  withLog,
  type Appended,
  type LineRange,
  type Recovered,
} from './log-lines'
import { logIndexPath, openIndexStore, removeIndexFiles, type LogIndexStore } from './log-index-store'

/** A smaller log gets no index file: reading it takes about ten milliseconds. */
const FILE_FROM = 2 * 1024 * 1024
/** Bytes read at once; a longer tail is read in such steps (prepare). */
const STEP = 256 * 1024
/** Connections kept open. A closed one opens again in about a millisecond. */
const MAX_OPEN = 32

/** By log, the longest unused first: one connection holds the file alone. */
const open = new Map<string, LogIndex>()

export class LogIndex {
  private store: LogIndexStore | null = null
  /** Opened without a file because the log was small. */
  private small = false
  private preparing: Promise<void> | null = null
  /** Size of a log whose reading failed or ended at an unfinished line: no use waiting for it. */
  private unread = -1

  private readonly log: string

  constructor(log: string) {
    this.log = path.resolve(log)
  }

  /** Close every index, or those of the logs in dir. */
  static closeAll(dir = ''): void {
    for (const index of [...open.values()]) if (index.log.startsWith(dir)) index.close()
  }

  private size(): number {
    return fs.statSync(this.log, { throwIfNoEntry: false })?.size ?? 0
  }

  private db(): LogIndexStore {
    if (open.get(this.log) !== this) open.get(this.log)?.close()
    open.delete(this.log)
    open.set(this.log, this)
    if (this.store) return this.store
    for (const oldest of open.values()) {
      if (open.size <= MAX_OPEN) break
      oldest.close()
    }
    this.small = this.size() < FILE_FROM
    this.store = openIndexStore(this.small ? null : logIndexPath(this.log))
    if (!this.follows(this.store)) this.store.clear()
    return this.store
  }

  /** Whether the covered part of the log is still the one that was read. */
  private follows(store: LogIndexStore): boolean {
    const at = store.covered()
    if (at.until === 0) return true
    try {
      return withLog(
        this.log,
        (fd, { size, ino }) => ino === at.ino && size >= at.until && markOf(fd, at.line, at.until) === at.mark,
      )
    } catch {
      return false
    }
  }

  /** Bytes of the log the index has not read. */
  behind(): number {
    const store = this.db()
    const size = this.size()
    if (size === store.covered().until) return 0
    if (!this.follows(store)) store.clear()
    return size - store.covered().until
  }

  /** Whether a lookup needs no long read of the log now. */
  get ready(): boolean {
    return this.guard(() => this.behind() <= STEP || this.size() === this.unread)
  }

  /** Read the next step of the tail. False: no complete line was left. */
  private step(): boolean {
    const store = this.db()
    const from = store.covered().until
    return withLog(this.log, (fd, { size, ino }) => {
      let buf = readRange(fd, from, Math.min(size, from + STEP))
      while (!buf.includes(10) && from + buf.length < size)
        buf = readRange(fd, from, Math.min(size, from + buf.length * 4))
      const end = buf.lastIndexOf(10) + 1
      if (end === 0) return false
      const line = from + lineStart(buf, end)
      store.write({ until: from + end, line, mark: markOf(fd, line, from + end), ino }, (addId) => {
        for (let pos = 0; pos < end;) {
          const next = buf.indexOf(10, pos) + 1
          try {
            const entry = JSON.parse(buf.toString('utf8', pos, next - 1)) as JsonlEntry
            store.addEntry({ entry, offset: from + pos, end: from + next }, addId)
          } catch (error) {
            if (!(error instanceof SyntaxError)) throw error
          }
          pos = next
        }
      })
      return true
    })
  }

  /** Read the whole tail now. */
  catchUp(): void {
    const read = () => {
      if (this.behind() > 0) while (this.step());
    }
    try {
      this.guard(read)
    } catch (error) {
      if (!(error instanceof SqliteError)) throw error
      read()
    }
  }

  /** An index that fails is dropped: the next use builds a new one. */
  private guard<T>(use: () => T): T {
    try {
      return use()
    } catch (error) {
      if (error instanceof SqliteError) {
        warnLog('Conversation: log index failed, building it again', { log: this.log, error: String(error) })
        this.close(false)
        removeIndexFiles(logIndexPath(this.log))
      }
      throw error
    }
  }

  /** Read a long tail in steps, letting the server work in between. */
  prepare(): Promise<void> {
    return (this.preparing ??= this.follow().finally(() => (this.preparing = null)))
  }

  private async follow(): Promise<void> {
    if (this.ready) return
    this.db().building(true)
    let whole = false
    try {
      const work = new LongWork()
      while (this.guard(() => this.behind() > 0 && this.step())) if (work.over()) await work.pause()
      whole = this.behind() === 0
    } finally {
      this.unread = whole ? -1 : this.size()
      this.store?.building(false)
    }
  }

  offsetOf(uuid: string): number | undefined {
    return this.guard(() => this.db().offsetOf(uuid))
  }

  rowsOf(message: string): LineRange[] {
    return this.guard(() => this.db().rowsOf(message))
  }

  recovered(message: string): Recovered | undefined {
    return this.guard(() => this.db().recovered(message))
  }

  /** Rows were appended at `start`. An index that was not there yet reads
   *  them from the log when it gets that far. */
  appended(start: number, what: Appended): void {
    this.attempt(() => this.add(start, what))
  }

  /** What fails here is made up for by the next use, from the log. */
  private attempt(change: () => void): void {
    try {
      this.guard(change)
    } catch (error) {
      warnLog('Conversation: log index is behind its log', { log: this.log, error: String(error) })
    }
  }

  private add(start: number, { rows, recovered, lastLine }: Appended): void {
    const store = this.db()
    const last = rows.at(-1)
    const at = store.covered()
    if (at.until !== start || !last) return
    const ino = at.ino || fs.statSync(this.log).ino
    store.write({ until: last.end, line: last.offset, mark: markOfLine(lastLine), ino }, (addId) => {
      for (const row of rows) store.addEntry(row, addId)
      for (const [message, state] of recovered) store.setRecovered(message, state)
    })
    // The log outgrew an index in memory: the next use makes the file.
    if (this.small && last.end >= FILE_FROM) this.close()
  }

  /** The log was cut back to `size`, the end of a line. */
  cut(size: number): void {
    this.attempt(() => this.dropAfter(size))
  }

  private dropAfter(size: number): void {
    const store = this.db()
    if (store.covered().until <= size) return
    withLog(this.log, (fd, { ino }) => {
      const before = readRange(fd, Math.max(0, size - STEP), size)
      const line = size - before.length + lineStart(before, before.length)
      // A last line longer than a step: read the log again.
      if (line > 0 && line === size - before.length) return store.clear()
      for (const message of store.cut(size, { until: size, line, mark: markOf(fd, line, size), ino })) {
        const state = recoveredIn(fd, store.rowsOf(message))
        if (state) store.setRecovered(message, state)
      }
    })
  }

  /** `sound` false: after a failure. */
  close(sound = true): void {
    if (open.get(this.log) === this) open.delete(this.log)
    const store = this.store
    this.store = null
    store?.close(sound)
  }

  /** The log is gone or replaced. */
  remove(): void {
    this.close()
    removeIndexFiles(logIndexPath(this.log))
  }
}
