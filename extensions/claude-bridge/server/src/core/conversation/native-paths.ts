// Where a conversation's native transcripts are: the Claude CLI's project
// directory of a settings directory. A leaf module — the engine drivers that
// write native sessions import it without the conversation's machinery (which
// reaches the session code that loads those drivers).

import os from 'node:os'
import path from 'node:path'
import type { ConversationSegment } from './manifest'
import { computeProjectSlug } from '../pty/jsonl-watcher'

export function projectsDir(): string {
  return path.join(os.homedir(), '.claude', 'projects')
}

/** Slug directory of a settings directory (where its transcripts are). */
export function slugDirOf(settingsDir: string): string {
  return path.join(projectsDir(), computeProjectSlug(settingsDir))
}

/** Native transcript of a segment (Claude JSONL or Bridge's codex projection). */
export function nativeTranscriptPath(segment: Pick<ConversationSegment, 'nativeId' | 'settingsDir'>): string | null {
  return segment.nativeId ? path.join(slugDirOf(segment.settingsDir), `${segment.nativeId}.jsonl`) : null
}
