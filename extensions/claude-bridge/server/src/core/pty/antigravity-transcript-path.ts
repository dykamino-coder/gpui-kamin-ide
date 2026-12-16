import fs from 'node:fs'
import path from 'node:path'

const pointer = (dir: string, id: string) => path.join(dir, `.bridge-agy-transcript-${id}.json`)
// app_data_dir CLI: ~/.gemini/antigravity-cli в общем доме; точный путь приходит из хука.
// Читается только журнал внутри этого каталога, с документированным суффиксом.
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
/** Только чтение указателя сессии; общий дом не трогает (каталог — параметром). */
export function savedTranscript(appDir: string, dir: string, id: string): string | undefined {
  try {
    return checkedTranscript(appDir, id, JSON.parse(fs.readFileSync(pointer(dir, id), 'utf8')).path)
  } catch {
    return undefined
  }
}
