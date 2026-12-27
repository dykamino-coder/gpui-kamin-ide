// The SQLite file of a log index (log-index.ts): which connection is open, and
// whether what it holds can be trusted.
//
// Everything in it is derived from the log, so it is never repaired: an index
// in doubt is removed and built again. Writes are not flushed to disk
// (synchronous=OFF): a killed process loses nothing, a lost power supply may
// leave a damaged file, which the next open finds because the last use was
// not closed.

import fs from 'node:fs'
import { recordUuid } from './record-uuid'
import Database from 'better-sqlite3'
import { warnLog } from '../logging'
import { foldRecovered, type AppendedRow, type LineRange, type Recovered } from './log-lines'

// The first connection loads SQLite: when the server starts, not while a chat
// changes its engine and the others wait.
new Database(':memory:').close()

export const logIndexPath = (log: string) => `${log}.ids.db`

/** A new layout of the tables gets a new number: older files are rebuilt. */
const LAYOUT = 3
const CACHE_KIB = 256
const BUILD_CACHE_KIB = 8 * 1024

const TABLES = `
  CREATE TABLE ids(uuid TEXT PRIMARY KEY, at INTEGER NOT NULL, native TEXT, fork TEXT) WITHOUT ROWID;
  CREATE INDEX fork_ids ON ids(fork) WHERE fork IS NOT NULL;
  CREATE INDEX native_ids ON ids(native) WHERE native IS NOT NULL;
  CREATE TABLE rows(message TEXT, at INTEGER, until INTEGER NOT NULL, PRIMARY KEY(message, at)) WITHOUT ROWID;
  CREATE TABLE recovered(message TEXT PRIMARY KEY, shown TEXT NOT NULL, matched INTEGER NOT NULL) WITHOUT ROWID;
  CREATE TABLE covered(one INTEGER PRIMARY KEY, until INTEGER, line INTEGER, mark TEXT, ino INTEGER, ids INTEGER, closed INTEGER);
  INSERT INTO covered VALUES(1, 0, 0, '', 0, 0, 1);
  PRAGMA user_version=${LAYOUT};`

/** How far the index follows the log: the bytes up to `until`, whose last line
 *  starts at `line` and has the hash `mark`, in the file `ino`. */
export interface Covered {
  until: number
  line: number
  mark: string
  ino: number
}

function connect(file: string): Database.Database {
  const db = new Database(file, { timeout: 0 })
  try {
    // One connection has the file to itself: without a lock per statement a
    // row costs a quarter of the time.
    db.pragma('locking_mode=EXCLUSIVE')
    db.pragma('synchronous=OFF')
    db.pragma('journal_mode=PERSIST')
    db.pragma(`cache_size=-${CACHE_KIB}`)
    if (db.pragma('user_version', { simple: true }) === LAYOUT && sound(db)) return db
    const old = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all() as string[]
    for (const name of old) db.exec(`DROP TABLE "${name}"`)
    db.exec(`BEGIN;${TABLES}COMMIT`)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

/** A use that was not closed may have left a damaged file behind. */
function sound(db: Database.Database): boolean {
  const { closed, ids } = db.prepare('SELECT closed, ids FROM covered').get() as { closed: number; ids: number }
  if (closed) return true
  return (
    db.pragma('quick_check(1)', { simple: true }) === 'ok' &&
    db.prepare('SELECT count(*) FROM ids').pluck().get() === ids
  )
}

const isBusy = (error: unknown) => error instanceof Database.SqliteError && error.code.startsWith('SQLITE_BUSY')

export function removeIndexFiles(file: string): void {
  for (const part of [file, `${file}-journal`]) fs.rmSync(part, { force: true })
}

/** Open the index at `file`; one that cannot be read is made anew, and where
 *  no file can be made the index lives in memory. */
export function openIndexStore(file: string | null): LogIndexStore {
  if (file) {
    try {
      return new LogIndexStore(connect(file))
    } catch (error) {
      warnLog('Conversation: log index is unreadable', { file, error: String(error) })
      if (isBusy(error)) return new LogIndexStore(connect(':memory:')) // another process has it
    }
    try {
      removeIndexFiles(file)
      return new LogIndexStore(connect(file))
    } catch (error) {
      warnLog('Conversation: log index file cannot be used, keeping it in memory', { file, error: String(error) })
    }
  }
  return new LogIndexStore(connect(':memory:'))
}

export class LogIndexStore {
  private readonly sql
  private used = false

  constructor(private readonly db: Database.Database) {
    this.sql = {
      covered: db.prepare('SELECT until, line, mark, ino FROM covered'),
      cover: db.prepare('UPDATE covered SET until=?, line=?, mark=?, ino=?, ids=ids+?, closed=0'),
      at: db.prepare('SELECT at FROM ids WHERE uuid=?').pluck(),
      source: db.prepare('SELECT uuid FROM ids WHERE native=? OR fork=?').pluck(),
      addId: db.prepare('INSERT OR IGNORE INTO ids VALUES(?, ?, ?, ?)'),
      rows: db.prepare('SELECT at AS offset, until AS end FROM rows WHERE message=? ORDER BY at'),
      addRow: db.prepare('INSERT OR REPLACE INTO rows VALUES(?, ?, ?)'),
      recovered: db.prepare('SELECT shown, matched FROM recovered WHERE message=?'),
      recover: db.prepare('INSERT OR REPLACE INTO recovered VALUES(?, ?, ?)'),
    }
  }

  covered(): Covered {
    return this.sql.covered.get() as Covered
  }

  offsetOf(uuid: string): number | undefined {
    const at = this.sql.at.get(uuid)
    if (at !== undefined) return at as number
    const source = this.copyOf(uuid)
    return source === undefined ? undefined : (this.sql.at.get(source) as number | undefined)
  }

  sourceOf(uuid: string): string | undefined {
    return this.sql.at.get(uuid) === undefined ? this.copyOf(uuid) : uuid
  }

  private copyOf(uuid: string): string | undefined {
    return this.sql.source.get(uuid, uuid) as string | undefined
  }

  rowsOf(message: string): LineRange[] {
    return this.sql.rows.all(message) as LineRange[]
  }

  recovered(message: string): Recovered | undefined {
    return this.sql.recovered.get(message) as Recovered | undefined
  }

  setRecovered(message: string, state: Recovered): void {
    this.sql.recover.run(message, state.shown, state.matched)
  }

  /** Take in one row of the log, inside `write`. */
  addEntry({ entry, offset, end }: AppendedRow, addId: (uuid: string, offset: number, fork?: string) => void): void {
    if (!entry || typeof entry !== 'object') return
    if (typeof entry.uuid === 'string' && entry.uuid) {
      const fork = (entry as { bridgeForkUuid?: unknown }).bridgeForkUuid
      addId(entry.uuid, offset, typeof fork === 'string' ? fork : undefined)
    }
    const message = entry.type === 'assistant' ? entry.message?.id : undefined
    if (!message) return
    this.sql.addRow.run(message, offset, end)
    const before = this.recovered(message)
    const state = foldRecovered(entry, before)
    if (state && state !== before) this.setRecovered(message, state)
  }

  /** One step: what `fill` adds, and that the index now follows the log to `to`. */
  write(to: Covered, fill: (addId: (uuid: string, offset: number, fork?: string) => void) => void): void {
    this.used = true
    this.db.transaction(() => {
      let added = 0
      fill((uuid, offset, fork) => {
        const native = recordUuid(uuid)
        added += this.sql.addId.run(uuid, offset, native === uuid ? null : native, fork ?? null).changes
      })
      this.sql.cover.run(to.until, to.line, to.mark, to.ino, added)
    })()
  }

  /** Drop everything at and after byte `size`. Returns the messages that lost
   *  a row: what was recovered of them has to be worked out again. */
  cut(size: number, to: Covered): string[] {
    let messages: string[] = []
    this.used = true
    this.db.transaction(() => {
      messages = this.db.prepare('SELECT DISTINCT message FROM rows WHERE until > ?').pluck().all(size) as string[]
      this.db.prepare('DELETE FROM rows WHERE until > ?').run(size)
      const lost = this.db.prepare('DELETE FROM ids WHERE at >= ?').run(size).changes
      const drop = this.db.prepare('DELETE FROM recovered WHERE message=?')
      for (const message of messages) drop.run(message)
      this.sql.cover.run(to.until, to.line, to.mark, to.ino, -lost)
    })()
    return messages
  }

  clear(): void {
    this.used = true
    this.db.exec(
      "BEGIN;DELETE FROM ids;DELETE FROM rows;DELETE FROM recovered;UPDATE covered SET until=0, line=0, mark='', ino=0, ids=0, closed=0;COMMIT",
    )
  }

  /** Random ids land all over the file: a long build needs a larger cache. */
  building(on: boolean): void {
    this.db.pragma(`cache_size=-${on ? BUILD_CACHE_KIB : CACHE_KIB}`)
    if (!on) this.db.pragma('shrink_memory')
  }

  /** `sound` false: after a failure, so the next open checks the file. */
  close(sound: boolean): void {
    if (!this.db.open) return
    try {
      if (sound && this.used) this.db.prepare('UPDATE covered SET closed=1').run()
    } finally {
      this.db.close()
    }
  }
}
