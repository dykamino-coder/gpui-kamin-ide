// The interruption is complete without these words. Never choose a parent,
// change Retry, touch the journal or withhold a stream on their account.
import fs from 'node:fs'
import { isUtf8 } from 'node:buffer'
import { hash } from 'node:crypto'
import { isInterruptUserEntry, isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import { readRange } from '../conversation/log-lines'
import type { PtySession } from '../types/pty'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'

const LIMIT = 16 * 1024 * 1024
type Proof = { key: string; size: number; digest: string }
export type Origin = {
  file: string
  question: string
  stamp: string
  prompt: string
  matches(message: unknown): boolean
}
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

/** Only read the end on the streaming path. A failed first look is final. */
export function questionAtDispatch(session: PtySession): Origin | undefined {
  try {
    const file = session.jsonlWatcher?.getFilePath()
    if (!file) return
    const fd = fs.openSync(file, 'r')
    try {
      const before = fs.fstatSync(fd, { bigint: true })
      const size = Number(before.size)
      if (!size || size > LIMIT) return
      const from = Math.max(0, size - 256 * 1024)
      const tail = readRange(fd, from, size)
      if (tail.length !== size - from || tail.at(-1) !== 10) return
      const start = tail.lastIndexOf(10, -2) + 1
      if (!start && from) return
      const row: ChatRow = JSON.parse(tail.toString('utf8', start))
      if (row.type !== 'user' || !row.uuid || !isPromptRow(row) || isInterruptUserEntry(row) || row.isSidechain) return
      const text = userText(row.message)
      if (!text || stamp(before) !== stamp(fs.fstatSync(fd, { bigint: true }))) return
      return {
        file,
        question: row.uuid,
        stamp: stamp(before),
        prompt: hash('sha256', tail.subarray(start)),
        matches: (message) => userText(message) === text,
      }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return
  }
}

/** At disconnect the prompt must still be the notice's own parent. On
 * reopening allow later turns after the identical prefix, but never reuse
 * an answer id from anywhere in the file, even on an older branch. */
function verify(file: string, preview: Preview, expected: Origin | Proof): Proof | undefined {
  try {
    const fd = fs.openSync(file, 'r')
    try {
      const stat = fs.fstatSync(fd, { bigint: true })
      const key = identity(stat)
      const end = Number(stat.size)
      const size = 'stamp' in expected ? end : expected.size
      if (!size || size > end || end > LIMIT || !preview.id) return
      if ('stamp' in expected ? stamp(stat) !== expected.stamp : key !== expected.key) return
      const bytes = readRange(fd, 0, end)
      if (bytes.length !== end || bytes.at(-1) !== 10 || !isUtf8(bytes)) return
      const digest = hash('sha256', bytes.subarray(0, size))
      if ('stamp' in expected) {
        if (hash('sha256', bytes.subarray(bytes.lastIndexOf(10, -2) + 1)) !== expected.prompt) return
      } else if (digest !== expected.digest) return
      let seen = false
      let nextTurn = false
      for (const line of bytes.toString('utf8').split('\n')) {
        if (!line.trim()) continue
        const row: ChatRow = JSON.parse(line)
        if (!row?.type || row.message?.id === preview.id) return
        // An old retry of an identical question would also match the request.
        if (
          'matches' in expected &&
          row.type === 'user' &&
          row.uuid !== preview.question &&
          expected.matches(row.message)
        )
          return
        if (row.uuid === preview.question) {
          if (seen || !isPromptRow(row)) return
          seen = true
        } else if (seen && isPromptRow(row)) nextTurn = true
        else if (seen && !nextTurn && row.type === 'assistant') return
      }
      if (seen && stamp(stat) === stamp(fs.fstatSync(fd, { bigint: true }))) return { key, size, digest }
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return
  }
}

export function saveWords(file: string, parent: string | null, held?: Origin & Preview) {
  if (!held || held.file !== file || held.question !== parent) return
  const { question, text, id, engine } = held
  const interruptedPreview = { question, text, id, engine }
  const proof = verify(file, interruptedPreview, held)
  if (proof) return { proof, interruptedPreview }
}

export function displayedNotice(file: string, saved: Saved): JsonlEntry {
  const { proof, interruptedPreview, ...base } = saved
  if (
    proof &&
    interruptedPreview &&
    saved.parentUuid === interruptedPreview.question &&
    verify(file, interruptedPreview, proof)
  )
    return { ...base, interruptedPreview } as Saved
  return base
}
