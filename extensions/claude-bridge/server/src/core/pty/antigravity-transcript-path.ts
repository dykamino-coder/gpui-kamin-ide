import fs from 'node:fs'
import path from 'node:path'

export const validAntigravityId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value)
/** The session directory's note of a conversation it ran. */
export const transcriptPointer = (dir: string, id: string) => path.join(dir, `.bridge-agy-transcript-${id}.json`)
// The CLI's app_data_dir: ~/.gemini/antigravity-cli in the shared home; a hook gives the exact path.
// Only a journal inside this folder is read, with the documented suffix.
export function checkedTranscript(appDir: string, id: string, input: unknown): string {
  if (typeof input !== 'string' || !path.isAbsolute(input)) throw new Error('Invalid native transcript path')
  const resolved = path.resolve(input)
  const relative = path.relative(appDir, resolved)
  const suffixes = ['transcript.jsonl', 'transcript_full.jsonl'].map((name) =>
    path.join('brain', id, '.system_generated', 'logs', name),
  )
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !suffixes.includes(relative))
    throw new Error('Native transcript is outside the Antigravity home')
  return resolved
}
/** Only reads the session's pointer; the shared home is not touched (the folder is a parameter). */
export function savedTranscript(appDir: string, dir: string, id: string): string | undefined {
  try {
    return checkedTranscript(appDir, id, JSON.parse(fs.readFileSync(transcriptPointer(dir, id), 'utf8')).path)
  } catch {
    return undefined
  }
}

/** Where agy keeps the full transcript of a conversation, noted in the session directory. */
export function noteTranscript(appDir: string, dir: string, id: string): string {
  const input = checkedTranscript(
    appDir,
    id,
    path.join(appDir, 'brain', id, '.system_generated', 'logs', 'transcript_full.jsonl'),
  )
  fs.writeFileSync(transcriptPointer(dir, id), JSON.stringify({ path: input }), { mode: 0o600 })
  return input
}
