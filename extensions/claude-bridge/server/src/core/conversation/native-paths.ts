// Where the Claude CLI keeps a session's transcripts: the one owner of that
// rule. Every reader and writer of `~/.claude/projects/` goes through here; no
// caller builds a project folder name by hand. A leaf module — the engine
// drivers that write native sessions import it without the conversation's
// machinery (which reaches the session code that loads those drivers).

import os from 'node:os'
import path from 'node:path'
import type { ConversationSegment } from './manifest'

/** Longest project folder name the CLI keeps uncut. */
const PROJECT_FOLDER_LIMIT = 200

/** null when the folder name no longer contains this full directory prefix. */
export function projectSlugPrefix(dir: string): string | null {
  if (path.resolve(dir).length >= PROJECT_FOLDER_LIMIT) return null
  return computeProjectSlug(dir) + '-'
}

export function projectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects')
}

/**
 * The CLI's project folder name for a directory (claude 2.x): every
 * non-alphanumeric character becomes '-'; a name over 200 characters is cut
 * and gets `-<base36 |hash(path)|>` appended, the hash being the 32-bit
 * `(h << 5) - h + charCode` over the whole path.
 */
export function computeProjectSlug(dir: string): string {
  const resolved = path.resolve(dir)
  const slug = resolved.replace(/[^a-zA-Z0-9]/g, '-')
  if (slug.length <= PROJECT_FOLDER_LIMIT) return slug
  let hash = 0
  for (let i = 0; i < resolved.length; i++) {
    hash = ((hash << 5) - hash + resolved.charCodeAt(i)) | 0
  }
  return `${slug.slice(0, PROJECT_FOLDER_LIMIT)}-${Math.abs(hash).toString(36)}`
}

/** Slug directory of a settings directory (where its transcripts are). */
export function slugDirOf(settingsDir: string, projects = projectsDir()): string {
  return path.join(projects, computeProjectSlug(settingsDir))
}

/** The CLI transcript of one conversation run from `settingsDir`. */
export function transcriptPathOf(settingsDir: string, conversationId: string, projects = projectsDir()): string {
  return path.join(slugDirOf(settingsDir, projects), `${conversationId}.jsonl`)
}

/** Native transcript of a segment (Claude JSONL or Bridge's codex projection). */
export function nativeTranscriptPath(segment: Pick<ConversationSegment, 'nativeId' | 'settingsDir'>): string | null {
  return segment.nativeId ? transcriptPathOf(segment.settingsDir, segment.nativeId) : null
}
