// Helpers for resuming + deleting Claude CLI sessions by their
// conversationId / settingsDir slug. Extracted from session-core.ts
// (Sprint 5 / Stage E1) — these are the FS-level reverse-engineering bits
// that bridge the gap between the JSONL projects/ slug and our own
// SESSIONS_BASE token-dir layout.

import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { debugLog, warnLog } from '../logging'
import { SESSIONS_BASE } from './session-settings'
import { archiveTranscript, readArchiveMeta, restoreArchivedTranscript } from './transcript-archive'
import { NO_REPAIR, repairJsonlTail, type JsonlRepairStats } from './jsonl-repair'
import { transcriptEngine } from './transcript-engine'
import { capabilitiesOf } from '../../shared/engine-capabilities'
import { MANIFEST_FILE } from '../conversation/manifest'
import {
  computeProjectSlug,
  projectsDir as cliProjectsDir,
  slugDirOf,
  transcriptPathOf,
} from '../conversation/native-paths'

export type { JsonlRepairStats } from './jsonl-repair'

/** Cross-platform basename: handles both / and \ separators (server may
 *  run on Linux with Windows paths inside JSONL). */
export function xbasename(p: string): string {
  const parts = p.split(/[/\\]/).filter(Boolean)
  return parts.length > 0 ? parts[parts.length - 1]! : ''
}

/**
 * Find or recreate the settingsDir for a previous conversation.
 *
 * The slug in ~/.claude/projects/ is the CLI's project folder name of
 * settingsDir (`computeProjectSlug`: cut and hashed past 200 characters).
 *
 * Strategy:
 * 1. Find slug dir containing <conversationId>.jsonl
 * 2. Try to find existing settingsDir in SESSIONS_BASE matching that slug
 * 3. If not found (e.g. /tmp cleared after container restart), reverse-
 *    compute the settingsDir path from the slug and recreate the dir.
 */
export async function findOrRecreateSettingsDir(conversationId: string, tokenId: string): Promise<string | null> {
  const projectsDir = cliProjectsDir()
  const found = await locateSettingsDir(projectsDir, conversationId, tokenId)
  if (found) return found
  // Never restore another token's transcript just because its id was named.
  const archived = readArchiveMeta(conversationId)
  if (!archived || !slugOwnedBy(archived.slug, tokenId)) return null

  // Nothing under projects/ holds this conversation. Claude Code sweeps that
  // tree by `cleanupPeriodDays`, so an idle conversation Bridge still lists can
  // simply have expired. Put our durable copy back and look once more — without
  // it the only outcome is a fresh session and a lost history (INC-2026-0054).
  if ((await restoreArchivedTranscript(projectsDir, conversationId)) === null) return null
  return locateSettingsDir(projectsDir, conversationId, tokenId)
}

/**
 * A projects/ slug directory belongs to the token iff the settings dir it was
 * built from sits in that token's own directory: the slug then holds
 * `-<tokenId>-` (token ids are UUIDs, so no other token can match). The same
 * rule the transcript export uses; legacy underscored token dirs slug the same.
 */
export function slugOwnedBy(slug: string, tokenId: string): boolean {
  const tokenSlug = tokenId.replace(/[^a-zA-Z0-9]/g, '-')
  return tokenSlug.replace(/-/g, '').length > 0 && slug.includes(`-${tokenSlug}-`)
}

async function locateSettingsDir(projectsDir: string, conversationId: string, tokenId: string): Promise<string | null> {
  const jsonlFilename = `${conversationId}.jsonl`

  try {
    if (!fs.existsSync(projectsDir)) return null
    const slugDirs = fs.readdirSync(projectsDir, { withFileTypes: true })
    for (const slugDir of slugDirs) {
      if (!slugDir.isDirectory()) continue
      // Resume by id is the caller's own conversations only: another token's
      // transcript with this id is treated exactly like a missing one.
      if (!slugOwnedBy(slugDir.name, tokenId)) continue
      const jsonlPath = path.join(projectsDir, slugDir.name, jsonlFilename)
      if (!fs.existsSync(jsonlPath)) continue

      const slug = slugDir.name
      const existing = scanForSettingsDirBySlug(slug)
      // A multi-engine conversation's log is Bridge's own (conversation/
      // unified-log.ts): no CLI resumes it, and the Claude repair would read
      // its codex segments as broken entries and cut them.
      const unified = existing !== null && fs.existsSync(path.join(existing, MANIFEST_FILE))
      // Repair before CLI reads it — without this CLI will pick a
      // synthetic <synthetic> UUID as previous_message_id → 400 forever,
      // or choke on a torn line / broken parentUuid chain left by a
      // mid-write kill (network drop → instant reconnect).
      if (!unified) {
        try {
          await repairJsonl(jsonlPath)
        } catch (e) {
          warnLog('repairJsonl failed', { jsonlPath, error: String(e) })
        }
      }
      // Archive AFTER the repair, so the durable copy is the resumable one.
      await archiveTranscript(jsonlPath, conversationId)
      if (existing) return existing

      // Not found — reverse the slug back to a path and recreate.
      // Slug format: -tmp-claude-bridge-sessions-TOKENID-CWD-SESSIONUUID
      // Original path: /tmp/claude-bridge-sessions/TOKENID-CWD/SESSIONUUID
      const reconstructed = reverseSlugToPath(slug, tokenId)
      if (reconstructed) {
        fs.mkdirSync(reconstructed, { recursive: true })
        debugLog('Resume: recreated settingsDir from slug', { slug, path: reconstructed })
        return reconstructed
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

/** Scan SESSIONS_BASE for a directory matching the given slug. */
export function scanForSettingsDirBySlug(slug: string): string | null {
  try {
    if (!fs.existsSync(SESSIONS_BASE)) return null
    const tokenDirs = fs.readdirSync(SESSIONS_BASE, { withFileTypes: true })
    for (const tokenDir of tokenDirs) {
      if (!tokenDir.isDirectory()) continue
      const tokenPath = path.join(SESSIONS_BASE, tokenDir.name)
      const sessionDirs = fs.readdirSync(tokenPath, { withFileTypes: true })
      for (const sessionDir of sessionDirs) {
        if (!sessionDir.isDirectory()) continue
        const candidate = path.join(tokenPath, sessionDir.name)
        if (computeProjectSlug(candidate) === slug) return candidate
      }
    }
  } catch {
    /* ignore */
  }
  return null
}

/** An existing token directory under SESSIONS_BASE whose slug is `slug`. */
function findTokenDirBySlug(slug: string): string | null {
  try {
    for (const entry of fs.readdirSync(SESSIONS_BASE, { withFileTypes: true })) {
      if (entry.isDirectory() && computeProjectSlug(path.join(SESSIONS_BASE, entry.name)) === slug) return entry.name
    }
  } catch {
    /* no base yet */
  }
  return null
}

/**
 * Reverse a slug back to a filesystem path. The slug is the CLI's project
 * folder name (`computeProjectSlug`) so we can't perfectly reverse, but we
 * know the prefix is SESSIONS_BASE and the trailing
 * 36-char block is a UUID (preserved literally — its hyphens survive the
 * slugify pass since they were already hyphens).
 *
 * After the base prefix the structure is TOKEN_DIR/SESSION_UUID, where
 * TOKEN_DIR = `<tokenId>[-<sanitizeDirName(cwd)>]`. Every candidate has the
 * same slug, so the CLI finds the transcript either way; the choice only
 * decides whether a DUPLICATE token directory appears (INC-2026-0070 side
 * issue: an underscored copy of the token id next to the real one). In order
 * of fidelity:
 * 1. an existing token directory with this exact slug (the usual case: the
 *    token's other sessions keep it alive);
 * 2. the caller's token id restored literally when the slug starts with it
 *    (its hyphens are real), the cwd remainder with -→_ because
 *    sanitizeDirName produces underscores;
 * 3. legacy: the whole token segment with -→_.
 *
 * A candidate whose own project folder name is not `slug` is refused: the CLI
 * would look for the transcript elsewhere and the resume would fail in a new,
 * wrongly named directory. A name the CLI cut and hashed (past 200 characters)
 * has lost the session id, so it cannot be rebuilt at all.
 */
export function reverseSlugToPath(slug: string, tokenId?: string): string | null {
  const rebuilt = reverseSlugCandidate(slug, tokenId)
  return rebuilt !== null && computeProjectSlug(rebuilt) === slug ? rebuilt : null
}

function reverseSlugCandidate(slug: string, tokenId?: string): string | null {
  const basePath = path.resolve(SESSIONS_BASE)
  const baseSlug = computeProjectSlug(basePath)
  if (!slug.startsWith(baseSlug + '-')) return null

  const remainder = slug.slice(baseSlug.length + 1)
  const uuidMatch = remainder.match(/^(.+)-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/)
  if (!uuidMatch) {
    // No UUID found — treat entire remainder as token dir name
    return path.join(SESSIONS_BASE, remainder)
  }
  const tokenDirSlug = uuidMatch[1]!
  const sessionUuid = uuidMatch[2]!
  const existing = findTokenDirBySlug(`${baseSlug}-${tokenDirSlug}`)
  if (existing) return path.join(SESSIONS_BASE, existing, sessionUuid)
  const tokenSlug = tokenId ? tokenId.replace(/[^a-zA-Z0-9]/g, '-') : ''
  if (tokenId && tokenSlug && (tokenDirSlug === tokenSlug || tokenDirSlug.startsWith(tokenSlug + '-'))) {
    const rest = tokenDirSlug.slice(tokenSlug.length + 1)
    const tokenDirName = rest ? `${tokenId}-${rest.replace(/-/g, '_')}` : tokenId
    return path.join(SESSIONS_BASE, tokenDirName, sessionUuid)
  }
  const tokenDirName = tokenDirSlug.replace(/-/g, '_')
  return path.join(SESSIONS_BASE, tokenDirName, sessionUuid)
}

// ---------------------------------------------------------------------------
// JSONL repair on resume
// ---------------------------------------------------------------------------

/**
 * Repair a Claude CLI conversation JSONL before --resume. Bounded to the
 * transcript tail and fully asynchronous — see `jsonl-repair.ts` for the
 * corruption model and why the whole file is never read here.
 */
export async function repairJsonl(jsonlPath: string): Promise<JsonlRepairStats> {
  // Only a Claude CLI transcript is repaired. Any other is Bridge's own
  // projection (codex: its assistant ids are codex item ids and it has no
  // stop_reason, which the Claude repair would read as synthetic/broken entries
  // and cut); that engine resumes from its own store anyway.
  if (capabilitiesOf(transcriptEngine(jsonlPath))?.transcript !== 'native') return NO_REPAIR
  return repairJsonlTail(jsonlPath)
}

/** Only an engine known not to chain its transcripts is excluded; an unverified
 *  or unknown one keeps the descent probe below. */
function mayHaveSuccessors(file: string): boolean {
  return capabilitiesOf(transcriptEngine(file))?.transcriptSuccessors !== false
}

/**
 * Найти самый свежий файл ЦЕПОЧКИ беседы в slug-каталоге. Резюм по id из
 * клиентского стора мог отстать от реального tip (watcher остановлен до смерти
 * CLI, гонка compact-links, двойной писатель) — тогда CLI форкает от старой
 * точки и хвост «пропадает» в осиротевшем файле. Watcher всё равно тейлит
 * самый свежий файл каталога — резюмим его же.
 *
 * Проба «кандидат — потомок X»: его активная родительская цепочка доходит
 * до tip X, в том числе через logicalParentUuid границ compact. Общий
 * предок двух ветвей и UUID вне активной цепочки не доказывают продолжение.
 * (fail-safe: резюмим что просили).
 */
export async function resolveNewestInChain(settingsDir: string, conversationId: string): Promise<string | null> {
  try {
    const dir = slugDirOf(settingsDir)
    let names: string[]
    try {
      names = await fsp.readdir(dir)
    } catch {
      return null
    }
    const files: { id: string; mtime: number; size: number }[] = []
    for (const f of names) {
      if (!f.endsWith('.jsonl')) continue
      try {
        const st = await fsp.stat(path.join(dir, f))
        if (st.size > 0) files.push({ id: f.slice(0, -'.jsonl'.length), mtime: st.mtimeMs, size: st.size })
      } catch {
        /* vanished */
      }
    }
    files.sort((a, b) => b.mtime - a.mtime)
    const base = files.find((f) => f.id === conversationId)
    if (!base || files[0]?.id === conversationId) return null
    const basePath = path.join(dir, `${conversationId}.jsonl`)
    if (!fs.existsSync(basePath)) return null // базы нет — не с чем сверять
    // Antigravity /clear creates independent chats in the same settings dir.
    // Touching an older projection on resume must never make it a successor.
    if (!mayHaveSuccessors(basePath)) return null
    const baseTip = await lastAncestryRow(basePath)
    if (!baseTip) return null
    for (const candidate of files) {
      if (candidate.id === conversationId || candidate.mtime < base.mtime) continue
      const candidatePath = path.join(dir, `${candidate.id}.jsonl`)
      if (!mayHaveSuccessors(candidatePath)) continue
      if (await descendsFrom(candidatePath, baseTip.uuid)) return candidate.id
    }
    return null
  } catch (e) {
    warnLog('resolveNewestInChain failed', { conversationId, error: String(e) })
    return null
  }
}

/** One link of a transcript's ancestry: a top-level chat row and its parent
 *  (a compact boundary links to the conversation it summarises). */
interface AncestryRow {
  uuid: string
  parent: string | null
}

const ANCESTRY_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Bytes read per step from the end of a transcript. */
const ANCESTRY_WINDOW_BYTES = 4 * 1024 * 1024
/** A parent the CLI wrote up to this many rows after its child is still found. */
const ANCESTRY_REORDER_ROWS = 256
/** A candidate read this far back without a proof is not taken as a continuation. */
const ANCESTRY_MAX_BYTES = 512 * 1024 * 1024
/** Proofs remembered per (file, size, mtime, tip): a resume asks again soon. */
const ANCESTRY_PROOFS_KEPT = 64

/** What the ancestry proof read and parsed (tests and diagnostics). */
export const ancestryProofCounters = { bytesRead: 0, rowsParsed: 0 }

function ancestryRow(text: string): AncestryRow | null {
  ancestryProofCounters.rowsParsed++
  try {
    const row = JSON.parse(text)
    const compact = row.type === 'system' && row.subtype === 'compact_boundary'
    if (row.isSidechain || (!compact && row.type !== 'user' && row.type !== 'assistant')) return null
    if (typeof row.uuid !== 'string' || !ANCESTRY_UUID.test(row.uuid)) return null
    const parent = compact ? (row.logicalParentUuid ?? row.parentUuid) : row.parentUuid
    return { uuid: row.uuid, parent: typeof parent === 'string' && ANCESTRY_UUID.test(parent) ? parent : null }
  } catch {
    return null // A torn or invalid record proves no parent link.
  }
}

/** Whether `file` holds the bytes of `text` anywhere, read in bounded windows
 *  without parsing a record. Every link the proof follows is a UUID value the
 *  CLI wrote into the file (JSON.stringify keeps it verbatim), so a file that
 *  never names the requested tip cannot descend from it. */
async function mentions(file: string, text: string): Promise<boolean> {
  const needle = Buffer.from(text)
  const fd = await fsp.open(file, 'r')
  try {
    const size = (await fd.stat()).size
    const buf = Buffer.allocUnsafe(Math.max(needle.length, Math.min(ANCESTRY_WINDOW_BYTES, size)))
    let end = size
    while (end > 0 && size - end < ANCESTRY_MAX_BYTES) {
      const start = Math.max(0, end - buf.length)
      const { bytesRead } = await fd.read(buf, 0, end - start, start)
      ancestryProofCounters.bytesRead += bytesRead
      if (buf.subarray(0, bytesRead).includes(needle)) return true
      if (start === 0 || bytesRead < end - start) return false
      // Windows overlap by the needle so a match across their edge is seen.
      end = start + needle.length - 1
    }
    return false
  } finally {
    await fd.close()
  }
}

/** The transcript's ancestry rows from its end towards its start, one bounded
 *  window at a time: memory is one window, however long the transcript. */
async function* ancestryFromEnd(file: string): AsyncGenerator<AncestryRow> {
  const fd = await fsp.open(file, 'r')
  try {
    const size = (await fd.stat()).size
    const buf = Buffer.allocUnsafe(Math.max(1, Math.min(ANCESTRY_WINDOW_BYTES, size)))
    let end = size
    while (end > 0 && size - end < ANCESTRY_MAX_BYTES) {
      const start = Math.max(0, end - ANCESTRY_WINDOW_BYTES)
      const { bytesRead } = await fd.read(buf, 0, end - start, start)
      ancestryProofCounters.bytesRead += bytesRead
      if (bytesRead < end - start) return
      const win = buf.subarray(0, bytesRead)
      // The window can start inside a record: the next window ends after it.
      const cut = start > 0 ? win.indexOf(0x0a) + 1 : 0
      if (start > 0 && cut === 0) {
        end = start // A record longer than a window proves nothing and is stepped over.
        continue
      }
      // A last line without its LF (end of file) is torn: it proves nothing.
      let next = win[bytesRead - 1] === 0x0a ? bytesRead : win.lastIndexOf(0x0a, bytesRead - 1) + 1
      const rows: AncestryRow[] = []
      while (next > cut) {
        const lf = next - 1
        const lineStart = lf > cut ? Math.max(cut, win.lastIndexOf(0x0a, lf - 1) + 1) : cut
        if (lineStart < lf) {
          const row = ancestryRow(win.toString('utf8', lineStart, lf))
          if (row) rows.push(row)
        }
        next = lineStart
      }
      for (const row of rows) yield row
      end = start > 0 ? start + cut : 0
    }
  } finally {
    await fd.close()
  }
}

/** The transcript's last ancestry row: the tip of its active branch. */
async function lastAncestryRow(file: string): Promise<AncestryRow | null> {
  for await (const row of ancestryFromEnd(file)) return row
  return null
}

const proofs = new Map<string, boolean>()

/** Whether the active branch of `file` (from its last row back through its
 *  parents and compact boundaries) passes through `tip`. Parents precede their
 *  children in the file, so one pass from the end follows the branch; a parent
 *  written shortly after its child is kept from the rows already passed. The
 *  read stops at the proof, at the branch's root, or after ANCESTRY_MAX_BYTES.
 *  A file that never names the tip is refused after a byte search, without
 *  parsing; an unchanged file (size, mtime) is not read again for the same tip. */
export async function descendsFrom(file: string, tip: string): Promise<boolean> {
  const stat = await fsp.stat(file)
  const key = `${file}\0${stat.size}\0${stat.mtimeMs}\0${tip}`
  const known = proofs.get(key)
  if (known !== undefined) return known
  const proven = (await mentions(file, tip)) && (await walkAncestry(file, tip))
  proofs.set(key, proven)
  if (proofs.size > ANCESTRY_PROOFS_KEPT) proofs.delete(proofs.keys().next().value!)
  return proven
}

async function walkAncestry(file: string, tip: string): Promise<boolean> {
  const passed = new Map<string, string | null>()
  const seen = new Set<string>()
  let want: string | null | undefined
  for await (const row of ancestryFromEnd(file)) {
    if (want === undefined) want = row.uuid
    if (row.uuid !== want) {
      passed.set(row.uuid, row.parent)
      if (passed.size > ANCESTRY_REORDER_ROWS) passed.delete(passed.keys().next().value!)
      continue
    }
    if (row.uuid === tip) return true
    seen.add(row.uuid)
    let link = row.parent
    // Parents the CLI wrote after this row were passed already.
    while (link && link !== tip && passed.has(link) && !seen.has(link)) {
      seen.add(link)
      link = passed.get(link) ?? null
    }
    if (link === tip) return true
    if (!link || seen.has(link)) return false
    want = link
  }
  return false
}
/**
 * Repair the transcript for a session that resumes via reuseSettingsDir
 * (model/effort restart). The projects/ slug is derived from the settingsDir
 * the same way CLI derives it, so we can locate the JSONL without scanning.
 */
export async function repairTranscriptForResume(
  settingsDir: string,
  conversationId: string,
): Promise<JsonlRepairStats> {
  const jsonlPath = transcriptPathOf(settingsDir, conversationId)
  if (!fs.existsSync(jsonlPath)) return NO_REPAIR
  try {
    const stats = await repairJsonl(jsonlPath)
    await archiveTranscript(jsonlPath, conversationId)
    return stats
  } catch (e) {
    warnLog('repairTranscriptForResume failed', { jsonlPath, error: String(e) })
    return NO_REPAIR
  }
}

/** Read the most recent real assistant model without loading a large transcript.
 * An explicit --model overrides Claude Code's restored model on --resume, so
 * the server must recover it before applying a new-session default. */
export function lastModelFromJsonlTail(jsonlPath: string): string | null {
  return lastModelEntryFromJsonlTail(jsonlPath)?.model ?? null
}

/** Как `lastModelFromJsonlTail`, но с меткой времени записи: выбор модели,
 *  сделанный ПОЗЖЕ последнего ответа, обязан пережить респаун (INC-2026-0053). */
export function lastModelEntryFromJsonlTail(
  jsonlPath: string,
  /** Only answers of this engine: a projection can also hold turns imported from another one. */
  engine?: string,
): { model: string; timestamp: string } | null {
  const hit = lastAssistantFieldFromJsonlTail(jsonlPath, (entry) => {
    if (engine && entry.engine !== engine) return null
    const model = entry.message?.model ?? entry.model
    return typeof model === 'string' && model && model !== '<synthetic>' ? model : null
  })
  return hit ? { model: hit.value, timestamp: hit.timestamp } : null
}

/** Effort level of the latest assistant row: Claude Code records the level a
 *  turn ran with as `effort` on each row (INC-2026-0099). */
export function lastEffortEntryFromJsonlTail(jsonlPath: string): { effort: string; timestamp: string } | null {
  const hit = lastAssistantFieldFromJsonlTail(jsonlPath, (entry) =>
    typeof entry.effort === 'string' && entry.effort ? entry.effort : null,
  )
  return hit ? { effort: hit.value, timestamp: hit.timestamp } : null
}

export function lastEffortEntryForResume(
  settingsDir: string,
  conversationId: string,
): { effort: string; timestamp: string } | null {
  return lastEffortEntryFromJsonlTail(transcriptPathOf(settingsDir, conversationId))
}

interface TailEntry {
  type?: string
  model?: unknown
  effort?: unknown
  timestamp?: unknown
  engine?: unknown
  message?: { model?: unknown }
}

/** Latest assistant row (bounded 8 MiB tail) for which `pick` yields a value. */
function lastAssistantFieldFromJsonlTail(
  jsonlPath: string,
  pick: (entry: TailEntry) => string | null,
): { value: string; timestamp: string } | null {
  let fd: number | undefined
  try {
    fd = fs.openSync(jsonlPath, 'r')
    const size = fs.fstatSync(fd).size
    const maxBytes = 8 * 1024 * 1024
    const start = Math.max(0, size - maxBytes)
    const buffer = Buffer.alloc(size - start)
    let read = 0
    while (read < buffer.length) {
      const count = fs.readSync(fd, buffer, read, buffer.length - read, start + read)
      if (count === 0) break
      read += count
    }
    const text = buffer.subarray(0, read).toString('utf8')
    const lines = text.slice(start === 0 ? 0 : text.indexOf('\n') + 1).split('\n')
    for (let i = lines.length - 1; i >= 0; i--) {
      let entry: TailEntry
      try {
        entry = JSON.parse(lines[i]!)
      } catch {
        continue
      }
      if (entry.type !== 'assistant') continue
      const value = pick(entry)
      if (value) return { value, timestamp: typeof entry.timestamp === 'string' ? entry.timestamp : '' }
    }
  } catch {
    /* missing or unreadable transcript: let Claude Code restore it */
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
  return null
}

export function lastModelForResume(settingsDir: string, conversationId: string): string | null {
  return lastModelEntryForResume(settingsDir, conversationId)?.model ?? null
}

export function lastModelEntryForResume(
  settingsDir: string,
  conversationId: string,
): { model: string; timestamp: string } | null {
  return lastModelEntryFromJsonlTail(transcriptPathOf(settingsDir, conversationId))
}
