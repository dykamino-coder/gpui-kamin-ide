// A preview belongs to the notice, never to the transcript or a completed
// step. Freeze just the words at disconnect, then check the final native tail.
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { offChain, visitLinesBackwards } from '../conversation/log-read'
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

function tail(file: string, id: string, through?: number) {
  const ids = new Set<string>()
  const otherAnswers: string[] = []
  const same: ChatRow[] = []
  let complete = false
  let question: string | undefined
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
        question = row.uuid
        return true
      }
      ids.add(row.uuid)
      if (row.type === 'assistant') {
        const message = row.message
        if (message?.stop_reason && message.stop_reason !== 'tool_use') complete = true
        if (message?.id === id) same.push(row)
        else otherAnswers.push(row.uuid)
      }
      return false
    },
    true,
    through,
  )
  if (!question) return
  const text = same
    .reverse()
    .map((r) => {
      const content = r.message?.content
      return typeof content === 'string'
        ? content
        : (content
            ?.filter((b) => b.type === 'text')
            .map((b) => b.text)
            .join('') ?? '')
    })
    .join('')
  return { question, ids, otherAnswers, same, text, complete }
}

export function holdPreview(session: PtySession) {
  const held = activePreview(session)
  if (!held) return
  const file = session.jsonlWatcher?.getFilePath()
  if (!file || (!held.parent && held.start?.file !== file)) return
  const start = tail(file, held.id, held.start?.bytes)
  if (!start || start.complete) return
  const { ids, question } = start
  if (held.parent && held.step === undefined && held.parent !== question && !ids.has(held.parent)) return
  const guard = projectionGuard(session, file, held)
  return (current: string) => {
    if (current !== file) return
    const end = tail(current, held.id)
    if (!end || end.question !== question) return null
    if (end.complete) return
    // A successful retry, a revision or a completed native step wins.
    if (end.otherAnswers.some((uuid) => !ids.has(uuid))) return
    if (end.same.some((r) => r.message?.stop_reason)) return
    if (guard && !pendingProjection(guard, file)) return
    if (end.text && !held.text.startsWith(end.text)) return
    // Mixed rows and unfinished tool results may disappear at resume.
    // Anchor on the prompt if the last record can go away. The client
    // reconciles the surviving prefix across page boundaries.
    const fragile = end.same.some((r) => {
      const c = r.message?.content
      return Array.isArray(c) && c.some((b) => b.type !== 'text')
    })
    const anchor = end.same.findLast((r) => {
      const c = r.message?.content
      return (
        typeof c === 'string' || (Array.isArray(c) && c.length && c.every((b) => b.type === 'text' && b.text?.trim()))
      )
    })
    if (!fragile && end.text === held.text) return
    return {
      interruptedPreview: { id: held.id, text: held.text, question, engine: session.engine },
      ...(guard ? { projectionGuard: guard } : {}),
      ...(fragile ? { parentUuid: anchor?.uuid ?? question } : {}),
    }
  }
}
