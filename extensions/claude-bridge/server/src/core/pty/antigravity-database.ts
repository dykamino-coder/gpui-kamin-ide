import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { defaultAntigravityHome } from './antigravity-home'

/** The conversation store of agy; null for an id agy cannot have given. */
export function antigravityDatabase(id: string): string | null {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  return path.join(defaultAntigravityHome(), '.gemini', 'antigravity-cli', 'conversations', `${id}.db`)
}

export function hasAntigravitySteps(id: string): boolean {
  const file = antigravityDatabase(id)
  if (!file || !fs.existsSync(file)) return false
  let db: Database.Database | undefined
  try {
    db = new Database(file, { readonly: true, fileMustExist: true })
    return !!db.prepare('SELECT 1 FROM steps LIMIT 1').get()
  } catch {
    return false
  } finally {
    db?.close()
  }
}
