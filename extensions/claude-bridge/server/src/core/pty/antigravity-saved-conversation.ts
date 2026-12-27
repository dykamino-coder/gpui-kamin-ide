// A conversation agy keeps in its shared home: whether it is there to continue,
// and its deletion.
import { retryBusy } from './antigravity-busy'
import fs from 'node:fs'
import path from 'node:path'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { warnLog } from '../logging'
import { runAntigravityCommand } from './antigravity-catalog'
import { forgetAntigravityTraces } from './antigravity-forget'
import { prepareAntigravityHome } from './antigravity-home'
import { projectionSidecars } from './antigravity-step-commit'
import { hasAntigravitySteps } from './antigravity-database'
import { savedTranscript, transcriptPointer, validAntigravityId } from './antigravity-transcript-path'
import { ConversationDeletionError } from './deletion-error'

/** SessionStart names the conversation before agy writes its transcript: an
 *  empty chat has nothing to resume yet. */
export async function hasAntigravityConversation(dir: string, id: string): Promise<boolean> {
  if (await retryBusy(() => hasAntigravitySteps(id))) return true
  const { appDir } = prepareAntigravityHome()
  const input = validAntigravityId(id) ? savedTranscript(appDir, dir, id) : undefined
  return !!input && fs.existsSync(input)
}
// agy keeps a conversation in its shared home (brain/<id>, conversations/<id>.db,
// its summary row): its own `conversations clean <id> --yes` deletes them.
// Only a conversation this Bridge session directory ran (its pointer) is touched.
// Live, agy 1.5.21 with 19 conversations (02.12): `clean --yes <id>` deleted
// only conversations/<id>.db; an unknown id deleted nothing and exited 1 with
// `conversation "<id>" not found`; without an id or filter it refuses to run.
// Bridge always names one validated id. agy has no exit code or output
// format of its own for "not found", so the outcome is the fact on disk:
// the deletion succeeded once conversations/<id>.db is gone (already gone,
// e.g. a repeated deletion, needs no clean); a database still there fails it.
export async function forgetAntigravityConversation(dir: string, id: string): Promise<void> {
  if (!validAntigravityId(id) || !fs.existsSync(transcriptPointer(dir, id))) return
  const { appDir } = prepareAntigravityHome()
  const database = path.join(appDir, 'conversations', `${id}.db`)
  let failure: unknown
  if (fs.existsSync(database))
    await runAntigravityCommand(['conversations', 'clean', '--yes', id]).catch((error: unknown) => {
      failure = error
    })
  if (fs.existsSync(database)) {
    const message = failure instanceof Error ? failure.message : 'the database is still there'
    warnLog('Antigravity conversation not deleted from its home', { error: message.slice(0, 200) })
    throw new ConversationDeletionError(
      'engine',
      'Antigravity could not delete this conversation from its home; try again.',
      { cause: failure },
    )
  }
  // agy's clean deletes the database and leaves brain/<id> with the
  // conversation's transcripts (seen live 02.12); Bridge's projection keeps
  // its cursor and step digests beside the projected transcript.
  fs.rmSync(path.join(appDir, 'brain', id), { recursive: true, force: true })
  await forgetAntigravityTraces(appDir, dir, id)
  const projected = nativeTranscriptPath({ settingsDir: dir, nativeId: id })
  if (projected) for (const side of projectionSidecars) fs.rmSync(projected + side, { force: true })
}
