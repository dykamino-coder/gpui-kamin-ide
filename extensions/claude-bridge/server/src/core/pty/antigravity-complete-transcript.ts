// agy keeps its own journal of a conversation; Bridge projects it into the
// chat's transcript while agy runs. A chat whose agy died is completed here,
// from the journal alone.
import fs from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { warnLog } from '../logging'
import { retryBusy } from './antigravity-busy'
import { prepareAntigravityHome } from './antigravity-home'
import { antigravityImports } from './antigravity-journal'
import { AGY_MODE_COMMANDS } from './antigravity-launch-modes'
import { AntigravityTranscript } from './antigravity-transcript'
import { savedTranscript, validAntigravityId } from './antigravity-transcript-path'

export async function completeAntigravityTranscript(settingsDir: string, nativeId: string): Promise<void> {
  if (!validAntigravityId(nativeId)) return
  const { appDir } = prepareAntigravityHome()
  const input = savedTranscript(appDir, settingsDir, nativeId)
  if (!input || !fs.existsSync(input)) return
  const transcript = new AntigravityTranscript(
    input,
    nativeTranscriptPath({ settingsDir, nativeId })!,
    nativeId,
    (reason) => warnLog('Antigravity transcript completed after its CLI', { nativeId, reason }),
    AGY_MODE_COMMANDS,
    antigravityImports(nativeId),
  )
  // One bounded piece at a time: a long journal must not hold up the other chats.
  for (let before = -1; before !== transcript.bytesRead;) {
    before = transcript.bytesRead
    await retryBusy(() => transcript.drain())
    await setImmediate()
  }
}
