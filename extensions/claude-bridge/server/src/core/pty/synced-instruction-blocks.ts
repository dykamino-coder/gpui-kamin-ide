// The synced instruction blocks of a session's CLAUDE.md: the user's
// (`# User Instructions (synced)`) and the project's
// (`# Project Instructions (synced)`). Each launch replaces its block with the
// snapshot's current text; a snapshot without that text (the upload left it
// out, or the snapshot was removed) removes the block, so a session never
// keeps instructions the client no longer sends.
import fs from 'node:fs'
import path from 'node:path'
import { debugLog } from '../logging'
import { stripSyncedBlocks } from './session-settings'

const HEADINGS = { user: '# User Instructions (synced)', project: '# Project Instructions (synced)' } as const

/** Whether the block now holds `content`. */
export function replaceSyncedBlock(
  settingsDir: string,
  kind: 'user' | 'project',
  content: string | undefined,
): boolean {
  const file = path.join(settingsDir, 'CLAUDE.md')
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
  const cleaned = stripSyncedBlocks(existing, { stripUser: kind === 'user', stripProject: kind === 'project' })
  if (content?.trim()) {
    fs.writeFileSync(file, `${cleaned.trimEnd()}\n\n${HEADINGS[kind]}\n\n${content}`, 'utf-8')
    debugLog('[sync] Appended synced instructions', { kind })
    return true
  }
  if (cleaned !== existing) {
    fs.writeFileSync(file, `${cleaned.trimEnd()}\n`, 'utf-8')
    debugLog('[sync] Removed synced instructions', { kind })
  }
  return false
}
