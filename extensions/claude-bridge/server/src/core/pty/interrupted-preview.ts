import fs from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { hash } from 'node:crypto'
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import { infoLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import type { PreviewReason } from '../logging/lifecycle-events'
import { offChain } from '../conversation/log-read'
import { readRange, withLog } from '../conversation/log-lines'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { matchesPrefix, placeholder, ResumedPrefix, type Prefix } from './interrupted-prefix'

const LIMIT = 16 * 1024 * 1024
type Proof = Prefix & { key: string; resumed?: Prefix }
const TAIL = 256 * 1024
type Dispatch = Proof & { file: string; stamp: string; sentAt: number }
type Refusal = { reason: PreviewReason }
type Question = Dispatch & { matches(text: string, retry?: boolean): boolean }
export type Origin = Question | Refusal
type Preview = NonNullable<ChatRow['interruptedPreview']>
type Saved = JsonlEntry & { proof?: Proof; interruptedPreview?: Preview }

function identity(stat: fs.BigIntStats) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/')
}

function stamp(stat: fs.BigIntStats) {
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
}

// The CLI can put a reminder in a separate block or join it to the
// question with a newline. Only whole, non-nested wrappers at the edges
// are transparent. Never join two pieces of user text across a reminder.
function withoutReminders(text: string): string {
  if (!text.includes('<system-reminder>')) return text
  const parts = text.split(/(<\/?system-reminder>)/)
  let prompt: string | undefined
  for (let i = 0; i < parts.length; i += 4) {
    if (i + 1 < parts.length && (parts[i + 1] !== '<system-reminder>' || parts[i + 3] !== '</system-reminder>'))
      return text
    const outside = parts[i]!
    if (!outside.trim()) continue
    if (prompt !== undefined) return text
    if (i && !/^\r?\n/.test(outside)) return text
    if (i + 1 < parts.length && !outside.endsWith('\n')) return text
    prompt = i ? outside.replace(/^\r?\n/, '') : outside
    if (i + 1 < parts.length) prompt = prompt.replace(/\r?\n$/, '')
  }
  return prompt ?? ''
}

/** The words of a message, without what the CLI adds around them. */
export function userText(message: unknown): string | undefined {
  const row = message as { role?: unknown; content?: unknown } | undefined
  if (row?.role !== 'user') return
  const content = row.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return
  let text: string | undefined
  for (const block of content) {
    if (block?.type !== 'text' || typeof block.text !== 'string') return
    if (withoutReminders(block.text) === '') continue
    if (text !== undefined) return
    text = block.text
  }
  return text
}

// A native request can leave before the CLI flushes its question. Pin
// the file boundary now, never a guess based on the previous turn.
export function questionAtDispatch(session: PtySession): Dispatch | Refusal {
  const sentAt = Date.now()
  try {
    const file = session.jsonlWatcher?.getFilePath()
    if (!file) return { reason: 'no-journal' }
    return withLog(file, (fd) => {
      const stat = fs.fstatSync(fd, { bigint: true })
      const size = Number(stat.size)
      if (size > LIMIT) return { reason: 'journal-size' }
      const from = Math.max(0, size - TAIL)
      const tail = readRange(fd, from, size)
      if (tail.length !== size - from || (size && tail.at(-1) !== 10)) return { reason: 'unfinished-journal' }
      return { file, sentAt, key: identity(stat), stamp: stamp(stat), size, digest: hash('sha256', tail) }
    })
  } catch {
    return { reason: 'journal-unreadable' }
  }
}

export function bindRequest(origin: Dispatch | Refusal, message: unknown): Origin {
  if ('reason' in origin) return origin
  const sent = userText(message)
  if (!sent) return { reason: 'request-mismatch' }
  const plain = withoutReminders(sent)
  return {
    ...origin,
    matches(text, retry = false) {
      // Only strip the outgoing wrapper. For rejection also consider
      // literal copies of a wrapped question in earlier turns.
      return sent === text || plain === text || (retry && plain === withoutReminders(text))
    },
  }
}

type Held = Question & Omit<Preview, 'question'> & { streamParent?: string | null; closed?: ReadonlySet<string> }

// Find one exact request in the journal, or locate the proven UUID on
// replay. A newly flushed question must have existed when the call left.
// Never step over another human question to find a match in the append.
function checkTurn(
  bytes: Buffer,
  target: Preview | Held,
  resumed?: ResumedPrefix,
): { question: string } | PreviewReason {
  const held = 'matches' in target ? target : undefined
  const chain = new Set<string>()
  const questions = new Set<string>()
  let question: string | undefined
  let nextTurn = false
  for (let start = 0, end; start < bytes.length; start = end) {
    end = bytes.indexOf(10, start) + 1
    const line = bytes.toString('utf8', start, end)
    if (!line.trim()) continue
    const row: ChatRow = JSON.parse(line)
    if (!row?.type) return 'invalid-row'
    resumed?.observe(row, start, end)
    if (row.message?.id === target.id) return 'answer-id-present'
    if (question && row.uuid === question) return 'invalid-question'
    const prompt = isPromptRow(row)
    if (prompt && row.uuid) {
      if (questions.has(row.uuid)) return 'invalid-question'
      questions.add(row.uuid)
    }
    if (!question) {
      if ('question' in target) {
        if (row.uuid !== target.question) continue
      } else {
        // A prior cut already owns this question, even if its words recur.
        // Never skip a prompt that arrived after this request left.
        if (end <= target.size && row.uuid && target.closed?.has(row.uuid)) continue
        const text = row.type === 'user' && userText(row.message)
        if (!text || !target.matches(text)) {
          if (text && target.matches(text, true)) return 'ambiguous-question'
          if (start >= target.size && prompt) return 'new-question'
          continue
        }
        if (start >= target.size && !(Date.parse(row.timestamp ?? '') < target.sentAt)) return 'late-question'
      }
      if (!prompt || !row.uuid || row.type !== 'user' || row.isSidechain || isInterruptUserEntry(row))
        return 'invalid-question'
      question = row.uuid
      chain.add(question)
      continue
    }
    if (nextTurn) continue
    if (prompt) {
      if (held) return 'new-question'
      nextTurn = true
    } else if (row.type === 'assistant' && !placeholder(row)) return 'assistant-present'
    else if (held && row.uuid && !offChain(row)) {
      if (!row.parentUuid || !chain.has(row.parentUuid) || chain.has(row.uuid)) return 'unrelated-row'
      chain.add(row.uuid)
    }
  }
  if (!question) return 'request-mismatch'
  if (held?.streamParent && !chain.has(held.streamParent)) return 'unrelated-stream'
  return { question }
}

// At shutdown prove that the read tail is intact and seal the whole prefix.
// Later turns can follow that prefix, but an official answer id wins anywhere.
function verify(
  file: string,
  target: Held | Preview,
  saved?: Proof,
): { question: string; proof: Proof } | PreviewReason {
  try {
    return withLog(file, (fd) => {
      const stat = fs.fstatSync(fd, { bigint: true })
      const key = identity(stat)
      const end = Number(stat.size)
      const held = 'matches' in target ? target : undefined
      const expected = saved ?? held!
      const { size } = expected
      if ((!held && !size) || (held && size > end) || end > LIMIT || !target.id) return 'journal-or-preview-size'
      if (held && (key !== expected.key || (end === size && stamp(stat) !== held.stamp))) return 'journal-changed'
      const bytes = readRange(fd, 0, end)
      if (bytes.length !== end || bytes.at(-1) !== 10 || !isUtf8(bytes)) return 'unfinished-journal'
      const start = held ? Math.max(0, size - TAIL) : 0
      // Save requires the original file. Replay can follow an atomic replacement
      // only if a complete sealed prefix, including the question, still matches.
      const intact = matchesPrefix(bytes, expected, start)
      const compare = intact ? undefined : saved?.resumed
      if (!intact && (!compare || !(compare.size > 0))) return 'journal-rewritten'
      const resumed = held || compare ? new ResumedPrefix(bytes, compare?.size) : undefined
      const turn = checkTurn(bytes, target, resumed)
      const normalized = resumed?.finish()
      if (compare && (normalized?.size !== compare.size || normalized.digest !== compare.digest))
        return 'journal-rewritten'
      if (typeof turn === 'string') return turn
      if (stamp(stat) !== stamp(fs.fstatSync(fd, { bigint: true }))) return 'journal-changing'
      return { ...turn, proof: saved ?? { key, size: end, digest: hash('sha256', bytes), resumed: normalized } }
    })
  } catch {
    return 'journal-unreadable'
  }
}

export function declineWords(sessionId: string, reason: PreviewReason): undefined {
  lifecycleLog('interrupted_preview_declined', { sessionId, reason })
  warnLog('Interrupted reply preview was not saved', { sessionId, reason })
}

export function saveWords(file: string, sessionId: string, held?: Held) {
  if (!held) return
  if (held.file !== file) return declineWords(sessionId, 'journal-switched')
  const result = verify(file, held)
  if (typeof result === 'string') return declineWords(sessionId, result)
  const { text, id, engine } = held
  return { proof: result.proof, interruptedPreview: { question: result.question, text, id, engine } }
}

export function displayedNotice(file: string, saved: Saved): JsonlEntry {
  const { proof, interruptedPreview, ...base } = saved
  if (!interruptedPreview) return base
  const result = !proof
    ? 'missing-proof'
    : saved.parentUuid !== interruptedPreview.question
      ? 'wrong-parent'
      : verify(file, interruptedPreview, proof)
  if (typeof result !== 'string') return { ...base, interruptedPreview } as Saved
  lifecycleLog('interrupted_preview_hidden', { sessionId: saved.sessionId, reason: result })
  const log = result === 'answer-id-present' || result === 'assistant-present' ? infoLog : warnLog
  log('Interrupted reply preview was not restored', { sessionId: saved.sessionId, reason: result })
  return base
}
