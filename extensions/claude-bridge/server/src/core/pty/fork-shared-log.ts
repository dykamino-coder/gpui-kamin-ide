import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { type ConversationRef, unifiedLogPath } from '../conversation/conversation-ref'
import { logRows } from '../conversation/log-rows'
import { nextLineStart, wholeLinesEnd } from '../conversation/log-read'
import { activeSegment, forgetManifest, loadManifest, saveManifest } from '../conversation/manifest'
import { slugDirOf, transcriptPathOf } from '../conversation/native-paths'
import { UnifiedLog } from '../conversation/unified-log'
import type { PtySession } from '../types/pty'
import { copyRowReceipts } from './attachment-storage'
import { copyRanges, journalRows } from './journal-rewrite'
import { prepareMessageFile, verifiedMessageText } from './message-file'
import { uploadDirectory, uploadRoots } from './session-uploads'

interface CopiedRow {
  uuid?: string
  forkedFrom?: { messageUuid?: string }
}

// The CLI may have assigned new UUIDs, or copied only a prefix for a rewind.
// Use the original row's position in the shared log, never a count of turns.
async function forkEnd(file: string, log: string): Promise<number> {
  const offsetOf = (await UnifiedLog.ready(log)).rowPositions()
  let last: number | undefined
  for await (const { row } of journalRows<CopiedRow>(file)) {
    const uuid = row.forkedFrom?.messageUuid ?? row.uuid
    if (typeof uuid === 'string') last = offsetOf(uuid) ?? last
  }
  return last === undefined ? wholeLinesEnd(log, true) : nextLineStart(log, last)
}

// A long composer message can live in the source's upload directory. Bring
// only verified bodies referenced by this prefix, never arbitrary files.
async function copyUploads(source: string, target: ConversationRef) {
  const roots = uploadRoots(source)
  await copyRowReceipts(roots, target.dir)
  for (const root of roots) {
    const dir = uploadDirectory(root)
    if (!(await fs.lstat(dir).catch(() => null))?.isDirectory()) continue
    for await (const item of await fs.opendir(dir)) {
      if (!item.isDirectory() || !item.name.startsWith('bridge-upload-')) continue
      for await (const { entry } of logRows(unifiedLogPath(target))) {
        const text = verifiedMessageText(entry, roots)
        if (text !== undefined) await prepareMessageFile(target.dir, text)
      }
      return
    }
  }
}

export async function discardFork(ref: ConversationRef) {
  forgetManifest(ref.dir)
  await fs.rm(slugDirOf(ref.dir), { recursive: true, force: true })
  await fs.rm(ref.dir, { recursive: true, force: true })
}

/** The native fork is for the engine. Its transcript can omit other engines'
 * turns, or contain a condensed handoff. Only the common log is a replay.
 * The new manifest owns just the new journal. Subsequent switches seed from
 * the copied history instead of reopening a native session of the source. */
export async function forkSharedLog(
  session: PtySession,
  nativeId: string,
  partial: boolean,
): Promise<ConversationRef | undefined> {
  const source = session.conversation
  if (!source) return
  if (!/^[\w-]+$/.test(nativeId)) throw new Error('Invalid fork identity')
  const manifest = loadManifest(source.dir)
  if (!manifest) throw new Error('Missing source conversation')
  session.segmentPump?.flush()
  const { engine, settingsDir, model, effort } = activeSegment(manifest)
  const file = transcriptPathOf(settingsDir, nativeId)
  const pos = wholeLinesEnd(file, true)
  const log = unifiedLogPath(source)
  const end = partial ? await forkEnd(file, log) : wholeLinesEnd(log, true)
  const id = randomUUID()
  const dir = path.join(path.dirname(source.dir), id)
  const ref = { id, dir }
  await fs.mkdir(dir)
  try {
    await fs.mkdir(slugDirOf(dir), { recursive: true })
    const syncedTo = await copyRanges(log, unifiedLogPath(ref), [{ start: 0, end }])
    await copyUploads(source.dir, ref)
    if (session.conversation !== source || session.state !== 'running')
      throw new Error('The source chat changed during the fork')
    const startedAt = new Date().toISOString()
    saveManifest({
      version: 1,
      ...ref,
      createdAt: startedAt,
      active: 0,
      segments: [
        {
          engine,
          settingsDir,
          model,
          effort,
          nativeId,
          otherChats: true,
          startedAt,
          syncedTo,
          logStart: 0,
          pump: { file, pos },
        },
      ],
    })
    return ref
  } catch (error) {
    await discardFork(ref)
    throw error
  }
}
