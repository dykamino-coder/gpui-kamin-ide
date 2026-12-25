import type { PtySession } from '../types/pty'
import type { Submission } from './cli-submission-state'
import type { InputSurface } from './terminal-input-screen'
import { warnLog } from '../logging'

const surfaces = new WeakMap<PtySession, Omit<InputSurface, 'draft'> & { draftLength?: number }>()

/** Сохраняем свидетельства детектора без текста переписки и черновика. */
export function observeSubmissionSurface(session: PtySession, surface: InputSurface): InputSurface {
  const { draft, ...facts } = surface
  surfaces.set(session, { ...facts, draftLength: draft?.length })
  return surface
}

/** Вызывается только при смене причины удержания, а не на каждом тике очереди. */
export function logSubmissionHold(
  session: PtySession,
  id: string,
  reason: string,
  handOffAt: number,
  /** The message on its way to the CLI, which holds the ones after it. */
  ahead?: Submission,
): string {
  const facts = {
    sessionId: session.id,
    engine: session.engine,
    submissionId: id,
    reason,
    handOffAt,
    ahead: ahead ? { id: ahead.id, state: ahead.state, acceptedAt: ahead.acceptedAt, cutIn: ahead.cutIn } : null,
    surface: surfaces.get(session) ?? null,
  }
  warnLog('submission:held', facts)
  console.warn('[submission:held]', JSON.stringify(facts))
  return reason
}
