// Files of the draft store that need care when it is read (draft-state.ts).
import fs from 'node:fs'
import path from 'node:path'

const DAMAGED = '.damaged'
/** Another window of the same profile can be between its two writes. */
const UNUSED_FOR_MS = 24 * 60 * 60_000

/** One unreadable draft must not take the drafts of every other chat with it:
 *  its file is kept beside them under another name and reported. */
export function setAside(file: string, error: unknown): void {
  console.warn('[bridge] A saved draft could not be read; its file is kept as ' + path.basename(file) + DAMAGED,
    error instanceof Error ? error.message : error)
  try {
    fs.renameSync(file, file + DAMAGED)
  } catch {
    // It stays where it is and is reported again at the next start.
  }
}

/** Attachments no draft names any more. Kept while a set-aside draft may name them. */
export function removeUnusedManifests(manifests: string, drafts: string, used: ReadonlySet<string>, now = Date.now()): void {
  try {
    if (!fs.existsSync(manifests)) return
    if (fs.existsSync(drafts) && fs.readdirSync(drafts).some((name) => name.endsWith(DAMAGED))) return
    for (const name of fs.readdirSync(manifests)) {
      if (used.has(name.replace(/\.json$/, ''))) continue
      const file = path.join(manifests, name)
      if (now - fs.statSync(file).mtimeMs > UNUSED_FOR_MS) fs.rmSync(file, { force: true })
    }
  } catch (error) {
    console.warn('[bridge] Could not remove unused draft attachments', error instanceof Error ? error.message : error)
  }
}