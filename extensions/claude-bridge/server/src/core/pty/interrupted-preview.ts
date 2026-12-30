// A preview belongs to the notice, never to the transcript or a completed
// step. Freeze just the words at disconnect, then check the final native tail.
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { readTurn } from './preview-origin'
import { activePreview } from './stream-delivery'
import { projectionGuard, pendingProjection, type ProjectionGuard } from './antigravity-preview-guard'

interface Preview {
  id: string
  text: string
  question: string
  engine?: string
}
type Saved = JsonlEntry & { interruptedPreview?: Preview; projectionGuard?: ProjectionGuard }

/** Never send local projection coordinates to a client. An authoritative
 * cleared step may leave NO assistant row to supersede a preview. */
export function displayedNotice(row: Saved, file: string): JsonlEntry {
  if (!row.projectionGuard) return row
  const { projectionGuard, interruptedPreview, ...notice } = row
  return pendingProjection(projectionGuard, file) ? ({ ...notice, interruptedPreview } as Saved) : notice
}

export function holdPreview(session: PtySession) {
  const held = activePreview(session)
  if (!held?.origin) return
  const { file, question, prior } = held.origin
  const guard = projectionGuard(session, file, held)
  return (current: string) => {
    if (current !== file) return null
    const end = readTurn(file, held.id, question)
    if (!end) return null
    // A newer prompt cannot inherit either the text or Retry. Keep the
    // interruption itself with the original question while it still exists.
    if (end.moved) return { parentUuid: question, retry: undefined }
    if (!held.text.trim() || end.complete || end.same.some((r) => r.message?.stop_reason)) return
    if (guard && !pendingProjection(guard, file)) return
    if (!guard && [...end.prior].some((uuid) => !prior.has(uuid))) return
    const written = end.same
      .map((row) => {
        const c = row.message?.content
        return typeof c === 'string' ? c : c?.map((b) => (b.type === 'text' ? b.text : '')).join('')
      })
      .join('')
    if (!held.text.startsWith(written)) return
    // Even a byte-for-byte match can vanish at the next native repair.
    // Stay on the last completed step or the question itself.
    return {
      parentUuid: end.anchor ?? question,
      interruptedPreview: { id: held.id, text: held.text, question, engine: session.engine },
      ...(guard ? { projectionGuard: guard } : {}),
    }
  }
}
