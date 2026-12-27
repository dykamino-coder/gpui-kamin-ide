// What a deletion from the dashboard needs besides the deletion of a chat
// itself (session-core.ts deleteSessionByConversationId): the dashboard lists
// transcripts, and one can be a part of a chat of several engines, or be left
// from a chat whose session directory is gone. And what a chat's deletion may
// take of a session directory it shares with another chat.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { conversationFiles } from '../conversation/delete-conversation'
import { manifestLayout } from '../conversation/manifest'
import { projectsDir, slugDirOf, transcriptIdOf } from '../conversation/native-paths'
import { projectOwner, settingsDirs } from '../conversation/project-owner'
import { forgetDigest } from '../engine/transcript-digest'
import type { PtySession } from '../types/pty'
import { purgePromptHistory, removeTracesIn } from './conversation-traces'
import { SESSIONS_BASE } from './session-paths'
import { lockDeletion } from './archive-deletion'
import { dropArchivedTranscript, readArchiveMeta } from './transcript-archive'

const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/

export interface ConversationParts {
  /** The chat's own id. */
  id: string
  /** Every id its transcripts are listed by, its own included. */
  ids: string[]
}

/** The chat of this token a transcript belongs to: the chat itself, or the one
 *  that lists it as the session of one of its engines. */
export async function conversationOf(tokenId: string, id: string): Promise<ConversationParts> {
  if (tokenId)
    for await (const { dir } of settingsDirs(SESSIONS_BASE, tokenId, false)) {
      const manifest = manifestOf(dir)
      if (!manifest || path.resolve(manifest.dir) !== path.resolve(dir)) continue
      const ids = conversationFiles(manifest).map(({ id }) => id)
      if (ids.includes(id)) return { id: manifest.id, ids: [...new Set(ids)] }
    }
  return { id, ids: [id] }
}

function manifestOf(dir: string) {
  try {
    return manifestLayout(dir)
  } catch {
    return null // an unreadable list of engines is not this chat's
  }
}

/** The list of engines in a session directory, when it is this chat's own. */
export function layoutOf(settingsDir: string, id: string): ReturnType<typeof manifestLayout> {
  const layout = manifestLayout(settingsDir)
  return layout && (layout.id === id || conversationFiles(layout).some((file) => file.id === id)) ? layout : null
}

/** The last step of a chat's deletion, its transcripts already gone: its
 *  session directory with the deletion's `mark`. `/clear` starts another chat
 *  in the directory of the one it leaves; while one is there, only what is
 *  named after the deleted chat goes. */
export function removeSessionDirectory(
  settingsDir: string,
  mark: string,
  ids: ReadonlySet<string>,
  live: Iterable<Pick<PtySession, 'settingsDir' | 'conversation'>>,
): void {
  const here = path.resolve(settingsDir)
  const slugDir = slugDirOf(settingsDir)
  const layout = manifestLayout(settingsDir)
  const shared =
    [...live].some(({ settingsDir: dir, conversation }) =>
      [dir, conversation?.dir].some((used) => used && path.resolve(used) === here),
    ) ||
    (layout && !conversationFiles(layout).some(({ id }) => ids.has(id))) ||
    (fs.existsSync(slugDir) && fs.readdirSync(slugDir).some(transcriptIdOf))
  for (const entry of fs.readdirSync(settingsDir)) {
    const file = path.join(settingsDir, entry)
    if (file === mark || (shared && ![...ids].some((id) => entry.includes(id)))) continue
    fs.rmSync(file, { recursive: true, force: true })
  }
  fs.rmSync(mark, { force: true })
  if (!shared) fs.rmdirSync(settingsDir)
}

/** Removes a transcript no session directory of its token leads to any more,
 *  with its side files, its prompts and its archived copy. `file`: where the
 *  statistics read it from. */
export async function removeOrphanTranscript(tokenId: string, id: string, file?: string): Promise<boolean> {
  if (!CONVERSATION_ID.test(id)) return false
  const projects = path.resolve(projectsDir())
  const slugs = new Set<string>()
  if (file && path.basename(file) === `${id}.jsonl`) {
    const folder = path.resolve(path.dirname(file))
    if (path.dirname(folder) === projects) slugs.add(path.basename(folder))
  }
  const archived = readArchiveMeta(id)?.slug
  const owned =
    archived !== undefined && (slugs.has(archived) || (await projectOwner(SESSIONS_BASE, tokenId)).owns(archived))
  if (owned) slugs.add(archived)
  if (slugs.size === 0) return false
  return lockDeletion(new Set([id]), async () => {
    await purgePromptHistory([id])
    let removed = false
    for (const slug of slugs) {
      const transcript = path.join(projects, slug, `${id}.jsonl`)
      await removeTracesIn(path.dirname(transcript), id)
      removed ||= fs.existsSync(transcript)
      await fsp.rm(transcript, { force: true })
      forgetDigest(transcript)
    }
    return (owned && dropArchivedTranscript(id, slugs)) || removed
  })
}
