import fs from 'fs'
import fsp from 'fs/promises'
import path from 'path'
import { debugLog, warnLog } from '../logging'
import { reverseSlugToPath, SESSIONS_BASE } from './session-paths'
import { lastAncestryRow, succeeds } from './transcript-ancestry'
import { archiveBeforeResume, readArchiveMeta, restoreArchivedTranscript } from './transcript-archive'
import { convertDataUrlImages } from './claude-log-images'
import { lastAssistantFieldFromJsonlTail } from './transcript-tail'
import { NO_REPAIR, repairJsonlTail, type JsonlRepairStats } from './jsonl-repair'
import { transcriptEngine } from './transcript-engine'
import { capabilitiesOf } from '@kamin/bridge-contracts/engine-capabilities'
import { projectOwner, type ProjectOwner } from '../conversation/project-owner'
import { isConversationDir } from '../conversation/manifest'
import {
  projectsDir as cliProjectsDir,
  slugDirOf,
  transcriptIdOf,
  transcriptPathOf,
} from '../conversation/native-paths'

export type { JsonlRepairStats } from './jsonl-repair'

export { reverseSlugToPath, xbasename } from './session-paths'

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
  const owner = await projectOwner(SESSIONS_BASE, tokenId)
  const found = await locateSettingsDir(projectsDir, conversationId, tokenId, owner)
  if (found) return found
  // Never restore another token's transcript just because its id was named.
  const archived = readArchiveMeta(conversationId)
  if (!archived || !owner.owns(archived.slug)) return null

  // Nothing under projects/ holds this conversation. Claude Code sweeps that
  // tree by `cleanupPeriodDays`, so an idle conversation Bridge still lists can
  // simply have expired. Put our durable copy back and look once more — without
  // it the only outcome is a fresh session and a lost history (INC-2026-0054).
  if ((await restoreArchivedTranscript(projectsDir, conversationId)) === null) return null
  return locateSettingsDir(projectsDir, conversationId, tokenId, owner)
}

async function locateSettingsDir(
  projectsDir: string,
  conversationId: string,
  tokenId: string,
  owner: ProjectOwner,
): Promise<string | null> {
  const jsonlFilename = `${conversationId}.jsonl`

  try {
    const slugDirs = await fsp.readdir(projectsDir, { withFileTypes: true })
    for (const slugDir of slugDirs) {
      if (!slugDir.isDirectory()) continue
      // Resume by id is the caller's own conversations only: another token's
      // transcript with this id is treated exactly like a missing one.
      if (!owner.owns(slugDir.name)) continue
      const jsonlPath = path.join(projectsDir, slugDir.name, jsonlFilename)
      if (!fs.existsSync(jsonlPath)) continue

      const slug = slugDir.name
      const existing = await owner.settingsDir(slug)
      // A multi-engine conversation's log is Bridge's own (conversation/
      // unified-log.ts): no CLI resumes it, and the Claude repair would read
      // its codex segments as broken entries and cut them.
      const unified = isConversationDir(existing ?? slug, conversationId)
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
      const root = existing ?? reverseSlugToPath(slug, tokenId)
      if (!root) continue
      if (!existing) {
        fs.mkdirSync(root, { recursive: true })
        debugLog('Resume: recreated settingsDir from slug', { slug, path: root })
      }
      // Archive after repair. Recover the upload receipts before preview.
      await archiveBeforeResume(jsonlPath, conversationId, root)
      return root
    }
  } catch {
    /* ignore */
  }
  return null
}

/** Repair a Claude CLI conversation JSONL before --resume: its tail
 *  (`jsonl-repair.ts`) and pictures Claude's API refuses (`claude-log-images.ts`). */
export async function repairJsonl(jsonlPath: string): Promise<JsonlRepairStats> {
  // Only a Claude CLI transcript is repaired. Any other is Bridge's own
  // projection (codex: its assistant ids are codex item ids and it has no
  // stop_reason, which the Claude repair would read as synthetic/broken entries
  // and cut); that engine resumes from its own store anyway.
  if (capabilitiesOf(transcriptEngine(jsonlPath))?.transcript !== 'native') return NO_REPAIR
  const converted = await convertDataUrlImages(jsonlPath)
  const stats = await repairJsonlTail(jsonlPath)
  return converted ? { ...stats, repaired: true } : stats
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
    for (const id of names.flatMap((name) => transcriptIdOf(name) ?? [])) {
      try {
        const st = await fsp.stat(path.join(dir, `${id}.jsonl`))
        if (st.size > 0) files.push({ id, mtime: st.mtimeMs, size: st.size })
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
      if (await succeeds(basePath, baseTip.uuid, candidatePath)) return candidate.id
    }
    return null
  } catch (e) {
    warnLog('resolveNewestInChain failed', { conversationId, error: String(e) })
    return null
  }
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
    await archiveBeforeResume(jsonlPath, conversationId, settingsDir)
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
  const hit = lastAssistantFieldFromJsonlTail(jsonlPath, 'model', (entry) => {
    if (engine && entry.engine !== engine) return null
    const model = entry.message?.model ?? entry.model
    return typeof model === 'string' && model && model !== '<synthetic>' ? model : null
  })
  return hit ? { model: hit.value, timestamp: hit.timestamp } : null
}

/** Effort level of the latest assistant row: Claude Code records the level a
 *  turn ran with as `effort` on each row (INC-2026-0099). */
export function lastEffortEntryFromJsonlTail(jsonlPath: string): { effort: string; timestamp: string } | null {
  const hit = lastAssistantFieldFromJsonlTail(jsonlPath, 'effort', (entry) =>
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

export function lastModelForResume(settingsDir: string, conversationId: string): string | null {
  return lastModelEntryForResume(settingsDir, conversationId)?.model ?? null
}

export function lastModelEntryForResume(
  settingsDir: string,
  conversationId: string,
): { model: string; timestamp: string } | null {
  return lastModelEntryFromJsonlTail(transcriptPathOf(settingsDir, conversationId))
}
