// Durable structural provenance for composer uploads. Native CLIs often keep
// only the submitted text; a path-looking line alone is never an attachment.
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import type { SubmissionContext } from '../types/submission'
import { withoutContextBlocks } from '../engine/handoff'

const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const location = (engine: string, nativeId: string, text: string) =>
  path.join(
    process.cwd(),
    'data',
    'submission-attachments',
    digest(`${engine}\0${nativeId}`),
    `${digest(withoutContextBlocks(text))}.json`,
  )

export function rememberAttachments(engine: string, nativeId: string, text: string, context?: SubmissionContext): void {
  if (!context?.attachments.length) return
  const file = location(engine, nativeId, text)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temporary = `${file}.${randomUUID()}.tmp`
  try {
    fs.writeFileSync(temporary, JSON.stringify(context.attachments.map((a) => a.path)), { mode: 0o600 })
    fs.renameSync(temporary, file)
  } finally {
    fs.rmSync(temporary, { force: true })
  }
}

export function submittedAttachments(engine: string, nativeId: string, text: string): string[] {
  try {
    const value: unknown = JSON.parse(fs.readFileSync(location(engine, nativeId, text), 'utf8'))
    return Array.isArray(value) && value.every((item) => typeof item === 'string') ? value : []
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}
