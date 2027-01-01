// One turn in the chat's journal: where its question is and whether it was answered.
import { isUtf8 } from 'node:buffer'
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import type { PreviewReason } from '../logging/lifecycle-events'
import { linesFrom } from '../conversation/log-lines'
import { offChain, scanBackwards } from '../conversation/log-read'

/** The longest turn whose words are kept. What came before it is not read. */
const LIMIT = 16 * 1024 * 1024
/** How far past the next question the official answer can still be written. */
const LATE = 1024 * 1024

function rowIn(line: Buffer | string): ChatRow | undefined {
  try {
    return JSON.parse(line.toString()) as ChatRow
  } catch {
    return
  }
}

const asks = (line: Buffer | string) => {
  const row = rowIn(line)
  return !!row && isPromptRow(row)
}

/** Where the question of a request starts: the one prompt written since the
 *  request left, or else the last one before it. Two written since cannot be
 *  told apart. */
export function askedAt(fd: number, size: number, end: number): number | PreviewReason {
  if (end - size > LIMIT) return 'journal-size'
  let at: number | undefined
  for (const { line, offset } of linesFrom(fd, size, end)) {
    if (!asks(line)) continue
    if (at !== undefined) return 'new-question'
    at = offset
  }
  if (at !== undefined) return at
  let start = size + 1
  scanBackwards(fd, size, (line) => {
    start -= Buffer.byteLength(line) + 1
    if (asks(line)) at = start
    return at !== undefined || size - start > LIMIT
  })
  return at ?? 'request-mismatch'
}

/** A reply the CLI writes for a turn that was cut. */
function placeholder(row: ChatRow) {
  if (row.type !== 'assistant' || row.message?.model !== '<synthetic>') return false
  const content = row.message.content
  const text =
    typeof content === 'string'
      ? content
      : content?.length === 1 && content[0]?.type === 'text'
        ? content[0].text
        : undefined
  return text?.trim() === 'No response requested.'
}

/** The question at `at`, if nothing up to the next one answers it. The official
 *  answer `answerId` wins even when it is written after that. `saving`: the turn
 *  was cut just now, so it is the last one, and its rows are a chain that the
 *  stream continued. */
export function readTurn(
  fd: number,
  at: number,
  end: number,
  answerId: string,
  asked: (row: ChatRow) => PreviewReason | undefined,
  saving?: { streamParent?: string | null },
): ChatRow | PreviewReason {
  const id = Buffer.from(JSON.stringify(answerId))
  const chain = new Set<string>()
  let question: ChatRow | undefined
  let next: number | undefined
  let read = at
  for (const { line, offset, end: lineEnd } of linesFrom(fd, at, end)) {
    read = lineEnd
    if (next !== undefined) {
      if (offset - next > LATE) break
      if (line.includes(id) && rowIn(line)?.message?.id === answerId) return 'answer-id-present'
      continue
    }
    if (lineEnd - at > LIMIT) return 'journal-size'
    if (!isUtf8(line)) return 'unfinished-journal'
    if (!line.toString().trim()) continue
    const row = JSON.parse(line.toString()) as ChatRow
    if (!row?.type) return 'invalid-row'
    if (row.message?.id === answerId) return 'answer-id-present'
    if (!question) {
      const refusal = asked(row)
      if (refusal) return refusal
      if (!isPromptRow(row) || !row.uuid || row.type !== 'user' || row.isSidechain || isInterruptUserEntry(row))
        return 'invalid-question'
      question = row
      chain.add(row.uuid)
    } else if (row.uuid === question.uuid) return 'invalid-question'
    else if (isPromptRow(row)) {
      if (saving) return 'new-question'
      next = offset
    } else if (row.type === 'assistant' && !placeholder(row)) return 'assistant-present'
    else if (saving && row.uuid && !offChain(row)) {
      if (!row.parentUuid || !chain.has(row.parentUuid) || chain.has(row.uuid)) return 'unrelated-row'
      chain.add(row.uuid)
    }
  }
  if (!question || (read < end && next === undefined)) return 'unfinished-journal'
  if (saving?.streamParent && !chain.has(saving.streamParent)) return 'unrelated-stream'
  return question
}
