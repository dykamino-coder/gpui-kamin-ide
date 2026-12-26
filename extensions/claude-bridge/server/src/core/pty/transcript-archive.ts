// Durable Bridge-owned copy of a conversation transcript (INC-2026-0054).
//
// Claude Code deletes project transcripts under `~/.claude/projects/` after
// `cleanupPeriodDays` (documented default 30). A conversation that Bridge still
// lists then cannot be resumed at all: `findOrRecreateSettingsDir` finds no
// `<id>.jsonl` in any slug dir, the server drops the requested id and starts a
// fresh session. Database rows survive, but they cannot make a conversation
// resumable — only the transcript file can.
//
// The contract the owner asked for is "resumable until explicitly deleted", and
// raising `cleanupPeriodDays` does not provide it: the setting takes a positive
// number of days, has no unlimited value, and is owned by the CLI, not by us.
// So Bridge keeps its own copy OUTSIDE the swept tree — under the server data
// directory, which is a mounted volume in production — and puts it back when
// the live file is gone. Explicit deletion removes the copy too.
//
// Deliberately NOT done here: no retention timer, no automatic restore of a
// repair `.bak-*`, and never an overwrite of an existing live transcript. A
// stale archive replacing a newer live file would be exactly the data loss this
// module exists to prevent.

import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'

import { withArchiveLock } from '../sync/lock'
import {
  appendTranscript,
  publishTranscript,
  sharesEnds,
  VERSION_NAME,
  type ArchiveOutcome,
} from './archive-publication'
import { getDataDir } from '../stats/database/lifecycle'
import { transcriptPathOf } from '../conversation/native-paths'
import { debugLog, warnLog } from '../logging'
import { fingerprintTranscript } from './jsonl-fingerprint'
import { looksResumable } from './transcript-probe'
import { copyBounded } from '../utils/bounded-copy'

/** Conversation ids come from the CLI and from client messages. The id becomes
 *  a directory name, so anything that is not a plain token is refused rather
 *  than sanitized — a "cleaned" id would silently address another archive. */
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

/** The contract is "resumable until explicitly deleted", so nothing here prunes
 *  by age — that is precisely the behaviour this module exists to undo. The
 *  cost is disk: the archive grows with the conversations the user keeps, and it
 *  holds full transcript text, same as the live files. An operator who does not
 *  want that copy on this host sets `KAMIN_TRANSCRIPT_ARCHIVE=off`; resume then
 *  behaves exactly as before, including losing expired conversations. */
function archivingEnabled(): boolean {
  return (process.env.KAMIN_TRANSCRIPT_ARCHIVE ?? '').toLowerCase() !== 'off'
}

export interface ArchiveMeta {
  /** `~/.claude/projects/<slug>/` the transcript was taken from — restoring
   *  needs it, because the slug is what ties the file to its settingsDir. */
  slug: string
  bytes: number
  archivedAt: string
  /** Generation identity of the archived tip: head hash and the live file's
   *  mtime when it was copied. Absent in archives written before versioning. */
  head?: string
  mtimeMs?: number
  /** Of the `bytes` archived. The live file still begins with them: it only grew. */
  sha256?: string
}

export function archiveRoot(): string {
  return path.join(getDataDir(), 'transcripts')
}

function entryDir(conversationId: string): string | null {
  if (!SAFE_ID.test(conversationId)) return null
  return path.join(archiveRoot(), conversationId)
}

export function archivedTranscriptPath(conversationId: string): string | null {
  const dir = entryDir(conversationId)
  return dir === null ? null : path.join(dir, 'transcript.jsonl')
}

/**
 * Keep a durable copy of the CURRENT generation of a live transcript.
 *
 * Length does not order generations: a repair legitimately shortens the file,
 * and a same-size rewrite changes it. So the archive follows the live file
 * whenever it differs (by size, head hash or mtime) and is itself resumable;
 * when the change is not a plain append to the archived generation, the
 * previous tip is first kept as a version, so no history is thrown away.
 */
export async function archiveTranscript(jsonlPath: string, conversationId: string): Promise<boolean> {
  if (!archivingEnabled()) return false
  const dir = entryDir(conversationId)
  if (dir === null) return false
  return withArchiveLock(dir, () => archiveGeneration(jsonlPath, conversationId, dir))
}

/** Opening a chat waits only for its first copy. A later one goes on beside the
 *  running chat: the kept copy covers the chat until then. */
export async function archiveBeforeResume(jsonlPath: string, conversationId: string): Promise<void> {
  const kept = readArchiveMeta(conversationId)
  const copying = archiveTranscript(jsonlPath, conversationId)
  if (!kept) await copying
}

async function archiveGeneration(jsonlPath: string, conversationId: string, dir: string): Promise<boolean> {
  let st: fs.Stats
  try {
    st = await fsp.stat(jsonlPath)
  } catch {
    return false
  }
  if (st.size === 0) return false

  const target = path.join(dir, 'transcript.jsonl')
  try {
    const meta = readArchiveMeta(conversationId)
    const existing = await fsp.stat(target).catch(() => null)
    const fp = await fingerprintTranscript(jsonlPath)
    if (existing && meta && meta.bytes === st.size && meta.head === fp?.head && meta.mtimeMs === st.mtimeMs) {
      return false // this generation is already the tip
    }
    const previousTime = Date.parse(meta?.archivedAt ?? '') || 0
    const next: Omit<ArchiveMeta, 'sha256'> = {
      slug: path.basename(path.dirname(jsonlPath)),
      bytes: st.size,
      archivedAt: new Date(Math.max(Date.now(), previousTime + 1)).toISOString(),
      ...(fp ? { head: fp.head } : {}),
      mtimeMs: st.mtimeMs,
    }
    let outcome: ArchiveOutcome | 'rewritten' = 'rewritten'
    if (existing) outcome = await appendTranscript(jsonlPath, target, st, next, meta)
    if (outcome === 'rewritten') {
      // An archive from before the sum was kept cannot tell a growth from a
      // rewrite in the middle: its ends decide, once.
      const grew = !meta?.sha256 && !!existing && (await sharesEnds(target, existing.size, jsonlPath, st.size))
      outcome = await publishTranscript(jsonlPath, target, st, next, existing && !grew ? meta : undefined)
    }
    if (outcome === 'refused') return false
    debugLog('Transcript archived', { conversationId, bytes: st.size, outcome })
    return true
  } catch (e) {
    warnLog('Transcript archive failed', { conversationId, error: String(e) })
    return false
  }
}

/** Archived superseded generations, oldest first (for explicit recovery): compressed
 *  by zstd, `zstd -d`; plain when written by an older server. */
export function archivedVersions(conversationId: string): string[] {
  const dir = entryDir(conversationId)
  if (dir === null) return []
  try {
    return fs
      .readdirSync(path.join(dir, 'versions'))
      .filter((f) => VERSION_NAME.test(f))
      .sort()
      .map((f) => path.join(dir, 'versions', f))
  } catch {
    return []
  }
}

export function readArchiveMeta(conversationId: string): ArchiveMeta | null {
  const dir = entryDir(conversationId)
  if (dir === null) return null
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8')) as Partial<ArchiveMeta>
    if (typeof raw.slug !== 'string' || raw.slug.length === 0) return null
    return {
      slug: raw.slug,
      bytes: Number(raw.bytes) || 0,
      archivedAt: String(raw.archivedAt ?? ''),
      ...(typeof raw.head === 'string' ? { head: raw.head } : {}),
      ...(typeof raw.mtimeMs === 'number' ? { mtimeMs: raw.mtimeMs } : {}),
      ...(typeof raw.sha256 === 'string' ? { sha256: raw.sha256 } : {}),
    }
  } catch {
    return null
  }
}

/**
 * Put an archived transcript back under `<projectsDir>/<slug>/<id>.jsonl` when
 * the live file is gone. Returns the restored path, or null when there is
 * nothing to restore, the copy fails its integrity check, or a live transcript
 * already exists — the live file always wins.
 */
export async function restoreArchivedTranscript(projectsDir: string, conversationId: string): Promise<string | null> {
  const dir = entryDir(conversationId)
  return dir ? withArchiveLock(dir, () => restoreGeneration(projectsDir, conversationId)) : null
}

async function restoreGeneration(projectsDir: string, conversationId: string): Promise<string | null> {
  const source = archivedTranscriptPath(conversationId)
  const meta = readArchiveMeta(conversationId)
  if (source === null || meta === null) return null
  if (!fs.existsSync(source)) return null
  // An append cut short by a crash may have left half a record behind the
  // confirmed bytes: those are whole.
  const whole = await looksResumable(source)
  if (!whole && !(await looksResumable(source, meta.bytes))) {
    warnLog('Archived transcript failed its integrity check; not restoring', { conversationId })
    return null
  }

  const targetDir = path.join(projectsDir, meta.slug)
  const target = path.join(targetDir, `${conversationId}.jsonl`)
  try {
    if (fs.existsSync(target)) return null
    await fsp.mkdir(targetDir, { recursive: true })
    const tmp = `${target}.restore-tmp`
    await copyBounded(source, tmp, whole ? {} : { limit: meta.bytes })
    await fsp.rename(tmp, target)
    debugLog('Transcript restored from the Bridge archive', { conversationId, slug: meta.slug })
    return target
  } catch (e) {
    warnLog('Transcript restore failed', { conversationId, error: String(e) })
    return null
  }
}

/** Explicit deletion of a conversation removes its durable copy as well —
 *  otherwise "delete" would leave a resumable transcript behind. */
export function dropArchivedTranscript(conversationId: string): boolean {
  const dir = entryDir(conversationId)
  if (dir === null) return false
  try {
    if (!fs.existsSync(dir)) return false
    fs.rmSync(dir, { recursive: true, force: true })
    debugLog('Archived transcript dropped', { conversationId })
    return true
  } catch (e) {
    warnLog('Dropping the archived transcript failed', { conversationId, error: String(e) })
    return false
  }
}

/** Archive the transcript of a session identified the way the server does it:
 *  by its settingsDir, whose slug is what Claude Code derives the projects/
 *  directory name from. Called when a session ends — a conversation that is
 *  never reopened must survive the sweep too, and the resume path alone would
 *  never have taken a copy of it. */
export async function archiveTranscriptForSession(settingsDir: string, conversationId: string): Promise<boolean> {
  if (!settingsDir || !conversationId) return false
  return archiveTranscript(transcriptPathOf(settingsDir, conversationId), conversationId)
}
