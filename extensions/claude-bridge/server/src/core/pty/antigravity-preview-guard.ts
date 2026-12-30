// A native step can finish with no text at all. The projection's existing
// ledger, including CLEARED steps, has the answer. Only ever read it.
import type { PtySession } from '../types/pty'
import { nativeTranscriptPath } from '../conversation/native-paths'
import { StepLedger } from './antigravity-step-ledger'
import { validAntigravityId } from './antigravity-transcript-path'

export interface ProjectionGuard {
  index: number
  nativeId?: string
  settingsDir?: string
}

export function projectionGuard(
  session: PtySession,
  file: string,
  preview: { step?: number | undefined; nativeId?: string | undefined },
): ProjectionGuard | undefined {
  if (preview.step === undefined) return
  const source = { settingsDir: session.settingsDir, nativeId: preview.nativeId }
  if (validAntigravityId(source.nativeId) && file !== nativeTranscriptPath({ ...source, nativeId: source.nativeId })) {
    return { index: preview.step, ...source }
  }
  return { index: preview.step }
}

export function pendingProjection(guard: ProjectionGuard, file: string) {
  try {
    const projection =
      guard.settingsDir && validAntigravityId(guard.nativeId)
        ? nativeTranscriptPath({ nativeId: guard.nativeId, settingsDir: guard.settingsDir })
        : file
    return !!projection && !StepLedger.load(projection + '.steps').has(guard.index)
  } catch {
    return false
  }
}
