import fs from 'node:fs'
import path from 'node:path'

// Only the generated filename and a numeric version may reach startup logs.
// The workspace executable recognizes safe startup errors across bundles.
export class JournalVersionError extends Error {
  override readonly name = 'StartupError'
  constructor(file: string, version: number) {
    super(`Cannot read ${path.basename(file)}: unsupported submission journal version ${version}`)
  }
}

export function siblingJournal(file: string, scope: string) {
  return path.join(path.dirname(file), 'workspace-submissions-v2-' + scope + '.json')
}

function exists(file: string) {
  try { fs.statSync(file); return true }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    return false
  }
}

function legacy(file: string) {
  return path.join(path.dirname(file), path.basename(file).replace('submissions-v2', 'submissions'))
}

export function journalExists(file: string) {
  return exists(file) || exists(legacy(file))
}

// The first successful atomic replacement is the import marker. Before
// that point a crash leaves v1 authoritative. Never fall back on EIO,
// parse failure, a newer version, or an empty (but valid) v2 journal.
export function readJournal(file: string, limit: number, allowTorn: boolean) {
  const source = exists(file) ? file : legacy(file)
  if (fs.statSync(source).size > limit) throw new Error('oversized')
  const raw = fs.readFileSync(source, 'utf8')
  let state
  try { state = JSON.parse(raw.replace(/^\uFEFF/, '')) }
  catch (error) {
    if (!allowTorn) throw error
    return { torn: source }
  }
  if (state.version !== (source === file ? 2 : 1)) {
    if (Number.isSafeInteger(state.version)) throw new JournalVersionError(source, state.version)
    throw new Error('Invalid journal version')
  }
  if (!/^[a-f0-9]{64}$/.test(state.scope)) throw new Error('Invalid scope')
  return { state }
}
