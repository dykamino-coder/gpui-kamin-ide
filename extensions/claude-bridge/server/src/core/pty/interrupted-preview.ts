import fs from 'node:fs'
import { hash } from 'node:crypto'
import type { ChatRow } from '@kamin/bridge-client/chat-view'
import { infoLog, warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import type { PreviewReason } from '../logging/lifecycle-events'
import { readRange, withLog } from '../conversation/log-lines'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { askedAt, readTurn } from './interrupted-turn'

/** The end of the journal that must be the same when the turn is cut. */
const TAIL = 256 * 1024
/** The question's row as it was at the cut. A notice of an earlier version has a
 *  digest of the whole journal instead: its question is known by the id. */
type Proof = { question?: string }
type Dispatch = { file: string; key: string; stamp: string; size: number; digest: string; sentAt: number }
type Refusal = { reason: PreviewReason }
type Question = Dispatch & { matches(text: string): boolean }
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
    // Only strip the outgoing wrapper: a question can quote one.
    matches: (text) => sent === text || plain === text,
  }
}

type Held = Question & Omit<Preview, 'question'> & { streamParent?: string | null; closed?: ReadonlySet<string> }

// A resume links rows anew when it drops a placeholder above them.
const digestOf = (row: ChatRow) => hash('sha256', JSON.stringify({ ...row, parentUuid: undefined }))

/** `check` on the open journal, if it stays the same meanwhile. */
function onJournal<T>(
  file: string,
  check: (fd: number, stat: fs.BigIntStats, end: number) => T | PreviewReason,
): T | PreviewReason {
  try {
    return withLog(file, (fd) => {
      const stat = fs.fstatSync(fd, { bigint: true })
      const result = check(fd, stat, Number(stat.size))
      if (typeof result !== 'string' && stamp(stat) !== stamp(fs.fstatSync(fd, { bigint: true })))
        return 'journal-changing'
      return result
    })
  } catch {
    return 'journal-unreadable'
  }
}

/** The question the cut words answer, in the journal their request was sent from. */
function askedFor(held: Held): ChatRow | PreviewReason {
  return onJournal(held.file, (fd, stat, end) => {
    const { size } = held
    if (!held.id || size > end) return 'journal-changed'
    if (identity(stat) !== held.key || (end === size && stamp(stat) !== held.stamp)) return 'journal-changed'
    const tail = readRange(fd, Math.max(0, size - TAIL), size)
    if (hash('sha256', tail) !== held.digest) return 'journal-rewritten'
    // An id that was there as the request left is another answer's.
    if (tail.includes(JSON.stringify(held.id))) return 'answer-id-present'
    const at = askedAt(fd, size, end)
    if (typeof at === 'string') return at
    const since = at >= size
    const asked = (row: ChatRow) => {
      const words = row.type === 'user' && userText(row.message)
      if (row.uuid && held.closed?.has(row.uuid)) return 'request-mismatch'
      if (!words || !held.matches(words)) return since ? 'new-question' : 'request-mismatch'
      if (!since) return
      if (tail.includes(`"uuid":${JSON.stringify(row.uuid)}`)) return 'invalid-question'
      return Date.parse(row.timestamp ?? '') < held.sentAt ? undefined : 'late-question'
    }
    return readTurn(fd, at, end, held.id, asked, held)
  })
}

export function declineWords(sessionId: string, reason: PreviewReason): undefined {
  lifecycleLog('interrupted_preview_declined', { sessionId, reason })
  warnLog('Interrupted reply preview was not saved', { sessionId, reason })
}

export function saveWords(file: string, sessionId: string, held?: Held) {
  if (!held) return
  if (held.file !== file) return declineWords(sessionId, 'journal-switched')
  const question = askedFor(held)
  if (typeof question === 'string') return declineWords(sessionId, question)
  const { text, id, engine } = held
  const proof: Proof = { question: digestOf(question) }
  return { proof, interruptedPreview: { question: question.uuid!, text, id, engine } }
}

/** A saved notice as the chat shows it: with the words while nothing has answered
 *  the question, whose row starts at `at`. */
export function displayedNotice(file: string, saved: Saved, at: number | undefined): JsonlEntry {
  const { proof, interruptedPreview, ...base } = saved
  if (!interruptedPreview) return base
  const result = !proof
    ? 'missing-proof'
    : saved.parentUuid !== interruptedPreview.question
      ? 'wrong-parent'
      : at === undefined
        ? 'invalid-question'
        : onJournal(file, (fd, _stat, end) =>
            readTurn(fd, at, end, interruptedPreview.id, (row) =>
              row.uuid !== interruptedPreview.question || (proof.question && proof.question !== digestOf(row))
                ? 'journal-rewritten'
                : undefined,
            ),
          )
  if (typeof result !== 'string') return { ...base, interruptedPreview } as Saved
  lifecycleLog('interrupted_preview_hidden', { sessionId: saved.sessionId, reason: result })
  const log = result === 'answer-id-present' || result === 'assistant-present' ? infoLog : warnLog
  log('Interrupted reply preview was not restored', { sessionId: saved.sessionId, reason: result })
  return base
}
