// Where the draft of a closed chat goes: a folder it can really be sent from.
import fs from 'node:fs'
import path from 'node:path'
import type { DraftNotice } from './draft-recovery.js'

/** A disk or a share that does not answer this long is taken as not connected. */
const ANSWER_MS = 5_000

/** 'away': nothing says that the folder is gone, only that it cannot be reached
 *  now: its disk or share is not connected, or refuses. */
async function look(folder: string): Promise<'there' | 'gone' | 'away'> {
  const stat = async (target: string) => {
    try { return (await fs.promises.stat(target)).isDirectory() ? 'there' : 'gone' }
    catch (error) { return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '') ? 'gone' : 'away' }
  }
  const answer = stat(folder).then(async found => found === 'gone' && await stat(path.parse(folder).root) !== 'there' ? 'away' : found)
  let timer: NodeJS.Timeout | undefined
  const silence = new Promise<'away'>(resolve => { timer = setTimeout(resolve, ANSWER_MS, 'away').unref() })
  try { return await Promise.race([answer, silence]) } finally { clearTimeout(timer) }
}

/** The chat's own folder while it exists or may come back, else the open project. */
export async function recoveryPlace(folder: string, project: string, closed: string): Promise<{ cwd: string; notice: DraftNotice }> {
  const found = folder ? await look(folder) : 'there'
  if (found === 'there') return { cwd: folder, notice: { text: closed } }
  if (found === 'away') return { cwd: folder, notice: { text: closed, away: folder } }
  return { cwd: project, notice: { text:
    `The folder ${path.normalize(folder)} is gone. This draft is now in ${project ? path.normalize(project) : 'a chat without a folder'}. ${closed}` } }
}

/** What the notice says now: a folder that is back needs no word. */
export async function noticeText({ text, away }: DraftNotice): Promise<string> {
  if (!away || await look(away) === 'there') return text
  return `The folder ${path.normalize(away)} is not available now. Connect its disk before sending, or copy this draft to another chat. ${text}`
}
