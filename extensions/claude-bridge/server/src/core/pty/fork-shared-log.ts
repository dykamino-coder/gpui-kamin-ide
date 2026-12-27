import { recordUuid } from '../conversation/record-uuid'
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
import { copyRanges, journalRows, mapJournal } from './journal-rewrite'
import { prepareMessageFile, verifiedMessageText } from './message-file'
import { uploadDirectory, uploadRoots } from './session-uploads'

interface CopiedRow {
  uuid?: string
  bridgeForkUuid?: string
  forkedFrom?: { messageUuid?: string }
}

// The inherited range in the new native journal can end before SessionStart.
// A prompt or reply already written past it still belongs to the pump.
async function forkPrefix(file: string, log: string, until: number) {
  const offsetOf = (await UnifiedLog.ready(log)).rowPositions()
  const aliases = new Map<number, string>()
  let pos = 0
  let end = 0
  for await (const { row, end: nativeEnd } of journalRows<CopiedRow>(file, until)) {
    const origin = row.forkedFrom?.messageUuid ?? row.uuid
    if (!origin) continue
    const offset = offsetOf(origin)
    if (offset === undefined) {
      if (row.forkedFrom) continue
      break
    }
    if (row.uuid && row.uuid !== origin) aliases.set(offset, row.uuid)
    pos = nativeEnd
    end = offset
  }
  return { pos, end: pos ? nextLineStart(log, end) : 0, aliases }
}

async function copyPrefix(log: string, target: string, end: number, aliases?: Map<number, string>) {
  if (!aliases?.size) return copyRanges(log, target, [{ start: 0, end }])
  // Keep canonical IDs for receipts, compaction and ancestry. One alias per
  // copied row survives restart and replaces the previous generation's ID.
  await mapJournal<CopiedRow>(
    log,
    target,
    (row, at) => {
      const alias = aliases.get(at)
      return alias ? { ...row, bridgeForkUuid: alias } : row
    },
    end,
  )
  return (await fs.stat(target)).size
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

// Duplicate SessionStart deliveries can overlap, or arrive after a restart.
// The native file identifies the fork even when its parent chat has changed.
const creating = new Map<string, Promise<ConversationRef | undefined>>()

export async function forkSharedLog(
  session: PtySession,
  nativeId: string,
  partial: boolean,
  onCreated?: (ref: ConversationRef) => void,
) {
  const source = session.conversation
  if (!source) return
  if (!/^[\w-]+$/.test(nativeId)) throw new Error('Invalid fork identity')
  const manifest = loadManifest(source.dir)
  if (!manifest) throw new Error('Missing source conversation')
  const { settingsDir } = activeSegment(manifest)
  const id = recordUuid('fork:' + path.resolve(settingsDir) + ':' + nativeId)
  if (source.id === id) return source
  const dir = path.join(path.dirname(source.dir), id)
  const pending = creating.get(dir)
  if (pending) return pending
  if (loadManifest(dir)?.id === id) return { id, dir }
  const fork = createFork({ id, dir }, session, nativeId, partial)
  creating.set(dir, fork)
  try {
    const branch = await fork
    // Only the creator can move the session. A replay of an earlier
    // SessionStart still identifies that chat but must not reactivate it.
    onCreated?.(branch)
    return branch
  } finally {
    creating.delete(dir)
  }
}

/** The native fork is for the engine. Its transcript can omit other engines'
 * turns, or contain a condensed handoff. Only the common log is a replay.
 * The new manifest owns just the new journal. Subsequent switches seed from
 * the copied history instead of reopening a native session of the source. */
async function createFork(ref: ConversationRef, session: PtySession, nativeId: string, partial: boolean) {
  const source = session.conversation!
  const manifest = loadManifest(source.dir)!
  session.segmentPump?.flush()
  const { engine, settingsDir, model, effort } = activeSegment(manifest)
  const file = transcriptPathOf(settingsDir, nativeId)
  const until = wholeLinesEnd(file, true)
  const log = unifiedLogPath(source)
  const prefix = partial ? await forkPrefix(file, log, until) : undefined
  const pos = prefix?.pos ?? until
  const end = prefix?.end ?? wholeLinesEnd(log, true)
  const { dir } = ref
  await fs.mkdir(dir)
  try {
    await fs.mkdir(slugDirOf(dir), { recursive: true })
    const syncedTo = await copyPrefix(log, unifiedLogPath(ref), end, prefix?.aliases)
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
