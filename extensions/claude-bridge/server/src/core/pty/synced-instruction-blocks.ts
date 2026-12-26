// The synced part of a session's CLAUDE.md, at its end: the user's instructions,
// the project's, and the list of the rules for certain files. It is written
// anew each time, so a session never keeps what the client no longer sends. The
// synced text has headings of its own; only the first of ours marks the start.
import fs from 'node:fs'
import path from 'node:path'
import { debugLog } from '../logging'

const HEADINGS = { user: '# User Instructions (synced)', project: '# Project Instructions (synced)' } as const
const STARTS = [...Object.values(HEADINGS), '# Rules for certain files (synced)']

function ownText(content: string): string {
  const lines = content.split('\n')
  const start = lines.findIndex((line) => STARTS.includes(line.trim()))
  return start < 0 ? content : lines.slice(0, start).join('\n')
}

/** `fileRules` has its own heading (synced-instructions.ts). */
export function writeSyncedBlocks(
  settingsDir: string,
  synced: { user?: string; project?: string; fileRules?: string },
): void {
  const file = path.join(settingsDir, 'CLAUDE.md')
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : ''
  const parts = (['user', 'project'] as const).flatMap((kind) =>
    synced[kind]?.trim() ? [`${HEADINGS[kind]}\n\n${synced[kind].trimEnd()}`] : [],
  )
  if (synced.fileRules) parts.push(synced.fileRules)
  const own = ownText(existing)
  if (!parts.length && own === existing) return
  fs.writeFileSync(file, `${[own.trimEnd(), ...parts].join('\n\n')}\n`, 'utf-8')
  debugLog('[sync] Wrote the synced part of the session CLAUDE.md', { parts: parts.length })
}
