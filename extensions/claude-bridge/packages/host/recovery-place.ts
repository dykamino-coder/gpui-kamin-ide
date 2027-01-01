// Where the draft of a closed chat goes: a folder it can really be sent from.
import fs from 'node:fs'
import path from 'node:path'
import type { DraftNotice } from './draft-recovery.js'
import { within } from '@kamin/bridge-contracts/within'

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
  return within(answer, ANSWER_MS, 'away')
}

/** The chat's own folder while it exists or may come back, else the open project. */
export async function recoveryPlace(folder: string, project: string, closed: string): Promise<{ cwd: string; notice: DraftNotice }> {
  const found = folder ? await look(folder) : 'there'
  if (found === 'there') return { cwd: folder, notice: { text: closed } }
  if (found === 'away') return { cwd: folder, notice: { text: closed, away: folder } }
  const gone = path.normalize(folder), now = project && path.normalize(project)
  return { cwd: project, notice: { folders: now ? [gone, now] : [gone],
    text: `The folder ${gone} is gone. This draft is now in ${now || 'a chat without a folder'}. ${closed}` } }
}

/** What the notice says now: a folder that is back needs no word. */
export async function noticeNow({ text, away, folders }: DraftNotice): Promise<Pick<DraftNotice, 'text' | 'folders'>> {
  if (!away || await look(away) === 'there') return { text, folders }
  const folder = path.normalize(away)
  return { folders: [folder], text: `The folder ${folder} is not available now. Connect its disk before sending, or copy this draft to another chat. ${text}` }
}
