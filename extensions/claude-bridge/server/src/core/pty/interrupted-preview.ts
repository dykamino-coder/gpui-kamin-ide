import fs from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { hash } from 'node:crypto'
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import { warnLog } from '../logging'
import { offChain } from '../conversation/log-read'
import { readRange, withLog } from '../conversation/log-lines'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

const LIMIT = 16 * 1024 * 1024
type Proof = { key: string; size: number; digest: string }
const TAIL = 256 * 1024
type Question = Proof & {
  file: string
  question: string
  stamp: string
  matches(message: unknown): boolean
}
export type Origin = Question | { reason: string }
type Preview = NonNullable<ChatRow['interruptedPreview']>
type Saved = JsonlEntry & { proof?: Proof; interruptedPreview?: Preview }

function identity(stat: fs.BigIntStats) {
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/')
}

function stamp(stat: fs.BigIntStats) {
  return [identity(stat), stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
}

// The CLI can retry an older request after the journal already advanced.
// Accept one plain user message, with or without a text block wrapper.
function userText(message: unknown): string | undefined {
  const row = message as { role?: unknown; content?: unknown } | undefined
  if (row?.role !== 'user') return
  const content = row.content
  if (typeof content === 'string') return content
  if (!Array.isArray(content) || content.some((b) => b?.type !== 'text' || typeof b.text !== 'string')) return
  const words = content.filter(
    (b) => !(b.text.startsWith('<system-reminder>') && b.text.trimEnd().endsWith('</system-reminder>')),
  )
  if (words.length === 1) return words[0].text
}

// Freeze the part we read at dispatch. On shutdown the CLI will often have
// appended attachments, accounting and mode changes to this same question.
function currentQuestion(file: string, fd: number): Origin {
  const stat = fs.fstatSync(fd, { bigint: true })
  const size = Number(stat.size)
  if (!size || size > LIMIT) return { reason: 'journal-size' }
  const from = Math.max(0, size - TAIL)
  const tail = readRange(fd, from, size)
  if (tail.length !== size - from || tail.at(-1) !== 10) return { reason: 'unfinished-journal' }
  let end = tail.length
  while (end > 1) {
    const start = tail.lastIndexOf(10, end - 2) + 1
    if (!start && from) break
    const line = tail.toString('utf8', start, end)
    end = start
    if (!line.trim()) continue
    const row: ChatRow = JSON.parse(line)
    if (row.type === 'assistant') return { reason: 'assistant-present' }
    if (!isPromptRow(row)) continue
    const text = userText(row.message)
    if (row.type !== 'user' || !row.uuid || isInterruptUserEntry(row) || row.isSidechain || !text)
      return { reason: 'unsupported-question' }
    if (stamp(stat) !== stamp(fs.fstatSync(fd, { bigint: true }))) return { reason: 'journal-changing' }
    return {
      file,
      question: row.uuid,
      key: identity(stat),
      stamp: stamp(stat),
      size,
      digest: hash('sha256', tail),
      matches: (message) => userText(message) === text,
    }
  }
  return { reason: 'no-question-in-tail' }
}

export function questionAtDispatch(session: PtySession): Origin {
  try {
    const file = session.jsonlWatcher?.getFilePath()
    if (!file) return { reason: 'no-journal' }
    return withLog(file, (fd) => currentQuestion(file, fd))
  } catch {
    return { reason: 'journal-unreadable' }
  }
}

export function bindRequest(origin: Origin, message: unknown): Origin {
  return 'reason' in origin || origin.matches(message) ? origin : { reason: 'request-mismatch' }
}

type Held = Question & Preview & { streamParent?: string | null }

// The first new human prompt ends this turn. At shutdown it would mean
// a stale stream; on replay it just bounds the search for an official reply.
function checkTurn(bytes: Buffer, preview: Preview, held?: Held): string | undefined {
  const chain = new Set<string>()
  let nextTurn = false
  for (const line of bytes.toString('utf8').split('\n')) {
    if (!line.trim()) continue
    const row: ChatRow = JSON.parse(line)
    if (!row?.type) return 'invalid-row'
    if (row.message?.id === preview.id) return 'answer-id-present'
    if (row.uuid === preview.question) {
      if (chain.size || !isPromptRow(row)) return 'invalid-question'
      chain.add(row.uuid)
      continue
    }
    // An old retry of an identical question would also match the request.
    if (held && row.type === 'user' && held.matches(row.message)) return 'ambiguous-question'
    if (!chain.size || nextTurn) continue
    if (isPromptRow(row)) {
      if (held) return 'new-question'
      nextTurn = true
    } else if (row.type === 'assistant') return 'assistant-present'
    else if (held && row.uuid && !offChain(row)) {
      if (!row.parentUuid || !chain.has(row.parentUuid) || chain.has(row.uuid)) return 'unrelated-row'
      chain.add(row.uuid)
    }
  }
  if (!chain.size) return 'missing-question'
  if (held?.streamParent && !chain.has(held.streamParent)) return 'unrelated-stream'
}

// At shutdown prove that the read tail is intact and seal the whole prefix.
// Later turns can follow that prefix, but an official answer id wins anywhere.
function verify(file: string, preview: Preview, expected: Held | Proof): Proof | string {
  try {
    return withLog(file, (fd) => {
      const stat = fs.fstatSync(fd, { bigint: true })
      const key = identity(stat)
      const end = Number(stat.size)
      const held = 'matches' in expected ? expected : undefined
      const { size } = expected
      if (!size || size > end || end > LIMIT || !preview.id) return 'journal-or-preview-size'
      if (key !== expected.key || (held && end === size && stamp(stat) !== held.stamp)) return 'journal-changed'
      const bytes = readRange(fd, 0, end)
      if (bytes.length !== end || bytes.at(-1) !== 10 || !isUtf8(bytes)) return 'unfinished-journal'
      const start = held ? Math.max(0, size - TAIL) : 0
      if (hash('sha256', bytes.subarray(start, size)) !== expected.digest) return 'journal-rewritten'
      const refusal = checkTurn(bytes, preview, held)
      if (refusal) return refusal
      if (stamp(stat) !== stamp(fs.fstatSync(fd, { bigint: true }))) return 'journal-changing'
      return held ? { key, size: end, digest: hash('sha256', bytes) } : expected
    })
  } catch {
    return 'journal-unreadable'
  }
}

export function declineWords(sessionId: string, reason: string): undefined {
  warnLog('Interrupted reply preview was not saved', { sessionId, reason })
}

export function saveWords(file: string, sessionId: string, held?: Held) {
  if (!held) return
  if (held.file !== file) return declineWords(sessionId, 'journal-switched')
  const { question, text, id, engine } = held
  const interruptedPreview = { question, text, id, engine }
  const proof = verify(file, interruptedPreview, held)
  if (typeof proof === 'string') return declineWords(sessionId, proof)
  return { proof, interruptedPreview }
}

export function displayedNotice(file: string, saved: Saved): JsonlEntry {
  const { proof, interruptedPreview, ...base } = saved
  if (
    proof &&
    interruptedPreview &&
    saved.parentUuid === interruptedPreview.question &&
    typeof verify(file, interruptedPreview, proof) !== 'string'
  )
    return { ...base, interruptedPreview } as Saved
  return base
}
