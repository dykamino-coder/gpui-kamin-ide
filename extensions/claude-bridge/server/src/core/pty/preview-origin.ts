// Capture the turn once, before the first snapshot leaves Bridge. An offset
// is not an identity: a rewind can replace the same bytes at the same path.
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import { offChain, visitLinesBackwards } from '../conversation/log-read'
import type { PtySession } from '../types/pty'

export interface PreviewOrigin {
  file: string
  question: string
  prior: Set<string>
}

/** Only a proven question can own a preview. When a newer prompt arrived
 * while stopping, look for the original one just to place the reason. */
export function readTurn(file: string, id: string, wanted?: string) {
  const prior = new Set<string>()
  const same: ChatRow[] = []
  let question: string | undefined
  let anchor: string | undefined
  let moved = false
  let complete = false
  let bytes = 0
  visitLinesBackwards(
    file,
    (line) => {
      if ((bytes += line.length) > 16 * 1024 * 1024) return true
      let row: ChatRow
      try {
        row = JSON.parse(line)
      } catch {
        return false
      }
      if (!row?.uuid || offChain(row)) return false
      if (isPromptRow(row) && !isInterruptUserEntry(row)) {
        if (!wanted || row.uuid === wanted) {
          question = row.uuid
          return true
        }
        moved = true
      }
      if (!moved && !anchor && row.type === 'assistant' && row.message?.stop_reason) anchor = row.uuid
      if (!moved && row.type === 'assistant') {
        if (row.message?.stop_reason && row.message.stop_reason !== 'tool_use') complete = true
        if (row.message?.id === id) {
          same.push(row)
          anchor = undefined
        } else prior.add(row.uuid)
      }
      return false
    },
    true,
  )
  if (question) return { file, question, moved, complete, same: same.reverse(), prior, anchor }
}

export function previewOrigin(
  session: PtySession,
  id: string,
  parent?: string | null,
  projected?: string,
): PreviewOrigin | undefined {
  try {
    const file = session.jsonlWatcher?.getFilePath?.()
    if (!file) return
    // A projector can publish a snapshot in the same batch as its prompt,
    // before that batch is flushed. Verify the supplied UUID again at exit.
    if (projected) return { file, question: projected, prior: new Set() }
    const turn = readTurn(file, id)
    if (!turn || turn.complete) return
    if (parent && parent !== turn.question && !turn.prior.has(parent) && !turn.same.some((row) => row.uuid === parent))
      return
    return { file, question: turn.question, prior: turn.prior }
  } catch {
    // A missing or damaged transcript must never block a live answer.
    return
  }
}
