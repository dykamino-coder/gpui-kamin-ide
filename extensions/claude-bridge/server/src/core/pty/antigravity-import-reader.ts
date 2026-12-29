import { present } from '../utils/file-state'
import Database from 'better-sqlite3'

/** One lazy connection per synchronous pass. A rewind can replace the database
 * between passes, or replace a step in place while retaining its index. */
export class AntigravityImports {
  private db?: Database.Database
  private query?: Database.Statement

  constructor(private readonly file: string | null) {}

  has(index: number): boolean {
    if (!this.db) {
      if (!this.file || !present(this.file)) return false
      this.db = new Database(this.file, { readonly: true, fileMustExist: true, timeout: 0 })
      if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='bridge_imports'").get()) {
        this.query = this.db.prepare(
          'SELECT 1 FROM bridge_imports b JOIN steps s ON s.idx=b.idx AND s.metadata=b.metadata WHERE b.idx=?',
        )
      }
    }
    return !!this.query?.get(index)
  }

  close(): void {
    this.query = undefined
    this.db?.close()
    this.db = undefined
  }
}
