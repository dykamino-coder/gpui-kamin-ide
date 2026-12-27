// Deleting a saved conversation from the caller's own token namespace.
import fsp from 'node:fs/promises'
import fs from 'fs'
import path from 'path'
import { debugLog, warnLog } from '../logging'
import { conversationFiles, deleteConversationFiles } from '../conversation/delete-conversation'
import { manifestLayout } from '../conversation/manifest'
import { slugDirOf } from '../conversation/native-paths'
import { forgetAttachments } from '../conversation/submission-attachments'
import { forgetDigest } from '../engine/transcript-digest'
import { registeredTimers } from '../utils/registered-timers'
import { holdDeletion } from './conversation-gate'
import { layoutOf, removeSessionDirectory } from './conversation-removal'
import { purgePromptHistory, removeNativeTraces } from './conversation-traces'
import { ConversationDeletionError } from './deletion-error'
import { forgetEffortSelection } from './effort-selection'
import { engineDrivers } from './engine-drivers'
import { forgetModelSelection } from './model-selection'
import { forgetModelSwitchNotes } from './model-switch-note'
import { sessions } from './session-registry'
import { SESSIONS_BASE, sanitizeDirName } from './session-settings'
import { archiveIdentity, dropArchivedTranscript } from './transcript-archive'

const { setTimeout } = registeredTimers('core.pty.conversation-delete')

/** Delete only data resolved inside the authenticated caller's token namespace. */
export async function deleteSessionByConversationId(
  conversationId: string,
  user: string,
  tokenId: string,
): Promise<{ ids: string[]; skipped: number }> {
  function refuse(): never {
    warnLog('Session data deletion refused: conversation not owned by caller', { conversationId, user })
    throw new ConversationDeletionError('not-found', 'Conversation not found in caller token namespace')
  }
  // Token IDs come from randomUUID(). A fixed-length ID makes the project
  // separator unambiguous; accepting a shortened ID could match another token.
  if (
    !tokenId ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(tokenId) ||
    !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(conversationId)
  )
    refuse()
  const basePath = path.resolve(SESSIONS_BASE)
  const isPlainDirectory = (dir: string): boolean => {
    try {
      const stat = fs.lstatSync(dir)
      return stat.isDirectory() && !stat.isSymbolicLink()
    } catch {
      return false
    }
  }
  if (!isPlainDirectory(basePath)) refuse()
  const tokenPaths = fs.readdirSync(basePath, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory()) return []
    if (entry.name !== tokenId) {
      if (!entry.name.startsWith(`${tokenId}-`)) return []
      const suffix = entry.name.slice(tokenId.length + 1)
      // Match only outputs of sanitizeDirName, including an underscore cut at
      // the 80-character limit. The sentinel prevents trimming that underscore.
      const canonical = sanitizeDirName(suffix.length === 80 ? `${suffix}x` : suffix)
      if (suffix.length > 80 || canonical !== suffix) return []
    }
    const tokenPath = path.join(basePath, entry.name)
    return isPlainDirectory(tokenPath) ? [tokenPath] : []
  })
  const archive = archiveIdentity(conversationId)
  let target: { settingsDir: string; jsonlPath: string } | undefined
  // A resumed ID can have several locations. Prefer the manifest over a
  // standalone transcript, even when the archive still names an earlier folder.
  search: for (const tokenPath of tokenPaths) {
    for (const entry of await fsp.readdir(tokenPath, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const settingsDir = path.join(tokenPath, entry.name)
      if (!(await plainFolder(settingsDir, false))) continue
      const projectDir = slugDirOf(settingsDir)
      const jsonlPath = path.join(projectDir, conversationId + '.jsonl')
      const archivedHere = archive?.meta?.slug === path.basename(projectDir)
      if (
        !archivedHere &&
        !fs.existsSync(path.join(settingsDir, deletionMark(conversationId))) &&
        !((await plainFolder(projectDir, false)) && fs.existsSync(jsonlPath))
      )
        continue
      if (manifestLayout(settingsDir)?.id === conversationId) {
        target = { settingsDir, jsonlPath }
        break search
      }
      if (!archive?.meta || archivedHere) target ??= { settingsDir, jsonlPath }
    }
  }
  if (!target) refuse()
  await waitForEndingSessions(tokenId, conversationId)
  debugLog('Deleting session data', { conversationId, settingsDir: target.settingsDir, user })
  // A multi-engine conversation: every segment's directory, native transcript
  // and archive go too (only directories under this token's session root).
  const tokenRoots = tokenPaths.map((p) => path.resolve(p))
  const owned = (dir: string) => tokenRoots.some((root) => isWithin(root, dir))
  // What an engine keeps of these native conversations outside the session
  // directories, while each directory still holds the driver's own record.
  const layout = layoutOf(target.settingsDir, conversationId)
  const all = layout ? conversationFiles(layout) : [{ dir: target.settingsDir, id: conversationId }]
  if (layout && path.resolve(layout.dir) !== path.resolve(target.settingsDir)) refuse()
  // Only verified locations of this exact ID may vouch for its single archive.
  const verified = new Set<(typeof all)[number]>()
  const slugs = new Map<string, Set<string>>()
  for (const part of all) {
    const { dir, id } = part
    const project = slugDirOf(dir)
    if (
      !owned(dir) ||
      !tokenRoots.includes(path.dirname(dir)) ||
      !(await plainFolder(dir, false)) ||
      !(await plainFolder(project, true))
    )
      continue
    verified.add(part)
    const locations = slugs.get(id) ?? new Set<string>()
    locations.add(path.basename(project))
    slugs.set(id, locations)
  }
  const natives: typeof all = []
  const skippedDirs = new Set<string>()
  for (const part of all) {
    const { dir, id } = part
    const main = dir === target.settingsDir && id === conversationId
    const archived = verified.has(part) && (id === conversationId ? archive : archiveIdentity(id))
    if (!verified.has(part) || (archived && !slugs.get(id)?.has(archived.slug))) {
      if (main) refuse()
      skippedDirs.add(dir)
      warnLog('Skipped inaccessible or unowned transcript during deletion', { conversationId, id })
      continue
    }
    natives.push(part)
  }
  const skipped = all.length - natives.length
  // From here until the files are gone no session may open this conversation
  // (createSession checks the mark), and one being opened stops the deletion.
  const ids = new Set([conversationId, ...natives.map(({ id }) => id)])
  if (
    [...sessions.values()].some(
      (s) =>
        s.tokenId === tokenId &&
        ((s.cliConversationId && ids.has(s.cliConversationId)) ||
          s.conversationAliases?.some((id) => ids.has(id)) ||
          (s.conversation && ids.has(s.conversation.id))),
    )
  )
    throw new ConversationDeletionError('active', 'A session of this conversation is still open.')
  const release = holdDeletion(tokenId, ids)
  if (!release)
    throw new ConversationDeletionError('active', 'This conversation is being opened or deleted; try again shortly.')
  try {
    // Every step can be repeated, and what lets a repeat find the
    // conversation goes last: the session directory with its deletion mark
    // (written first), the manifest naming the segments, the transcript and
    // the archive. A deletion that fails at any step leaves the conversation
    // findable, and its repeat removes the rest.
    const mark = path.join(target.settingsDir, deletionMark(conversationId))
    fs.writeFileSync(mark, '')
    // Engines first: a driver acts only while its own record is still in the session directory.
    for (const driver of engineDrivers()) for (const { dir, id } of natives) await driver.forgetNative?.(dir, id)
    await purgePromptHistory(ids)
    // Repair backups, subagent transcripts, the CLI's session-env and team.
    for (const { dir, id } of natives) await removeNativeTraces(dir, id)
    // Selections and notices are kept by the logical id or by a native one.
    for (const id of ids) forgetModelSelection(id)
    for (const id of ids) forgetEffortSelection(id)
    forgetModelSwitchNotes(ids)
    forgetAttachments(
      engineDrivers().map(({ id }) => id),
      ids,
    )
    for (const driver of engineDrivers()) driver.forgetConversation?.(tokenId, conversationId)
    // Segments, unified log and, last of them, the manifest.
    if (layout)
      deleteConversationFiles(
        target.settingsDir,
        (dir) => owned(dir) && tokenRoots.includes(path.dirname(path.resolve(dir))) && isPlainDirectory(dir),
        natives,
        skippedDirs,
      )
    // Do not follow a project-directory link even when an archive identified ownership.
    const projectDir = path.dirname(target.jsonlPath)
    if (isPlainDirectory(projectDir)) {
      fs.rmSync(target.jsonlPath, { force: true })
      forgetDigest(target.jsonlPath)
      if (fs.readdirSync(projectDir).length === 0) fs.rmdirSync(projectDir)
    }
    dropArchivedTranscript(conversationId)
    removeSessionDirectory(target.settingsDir, mark, ids, sessions.values())
    return { ids: [...ids], skipped }
  } finally {
    release()
  }
}

/** Marks a session directory whose conversation is being deleted. */
function deletionMark(conversationId: string): string {
  return `.bridge-deleting-${conversationId}`
}

/** Case-insensitive where the file system is (path.relative on Windows). */
function isWithin(root: string, dir: string): boolean {
  const relative = path.relative(root, path.resolve(dir))
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
}

/** How long a deletion waits for the chat's own session to end: the client
 *  ends it right before deleting, and the CLI flushes its transcript on exit. */
export const ENDING_SESSION_WAIT_MS = 20_000
/** An open chat whose end was asked for over its socket may not have been
 *  seen yet when the deletion request arrives on another connection. */
export const END_REQUEST_GRACE_MS = 3_000

async function waitForEndingSessions(tokenId: string, conversationId: string): Promise<void> {
  const matching = () =>
    [...sessions.values()].filter(
      (session) =>
        session.tokenId === tokenId &&
        (session.cliConversationId === conversationId ||
          session.conversationAliases?.includes(conversationId) ||
          session.conversation?.id === conversationId),
    )
  const started = Date.now()
  for (;;) {
    const live = matching()
    if (live.length === 0) return
    const elapsed = Date.now() - started
    const ending = live.every((session) => session.teardown)
    if (elapsed >= ENDING_SESSION_WAIT_MS || (!ending && elapsed >= END_REQUEST_GRACE_MS))
      throw new ConversationDeletionError(
        'active',
        'This conversation is open in a chat; close the chat and try again.',
      )
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

// An expired project can still have an archive. A missing settings folder
// cannot prove the segment belongs to this caller.
async function plainFolder(dir: string, allowMissing: boolean) {
  try {
    return (await fsp.lstat(dir)).isDirectory()
  } catch (error) {
    return allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT'
  }
}
