// A turn that ended with its server, its app or its computer ends with a service
// row that names the cause. The server knows the fact only while it stops the
// session, so it records the row then, next to the chat's transcript in a
// Bridge sidecar (`<transcript>.bridge-notices.jsonl`), and sends it to a
// client still connected. Every replay of the chat shows the row after the last
// record the turn wrote; it never enters the transcript, so no engine reads it.
// The chat draws it as an error-level system row (TurnErrorNotice) and offers
// to send the turn's message again (client view/turn-retry.ts).
import fs from 'node:fs'
import { appendRecord } from '../conversation/journal-record'
import { noticesFile } from '../conversation/notices-file'
import { randomUUID } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { isPromptRow, type ChatRow } from '@kamin/bridge-client/chat-view'
import { readIfPresent } from '../utils/file-state'
import { lastUuidIn, visitLinesBackwards } from '../conversation/log-read'
import { warnLog } from '../logging'
import { lifecycleLog } from '../logging/lifecycle'
import { readHistoryPage } from './jsonl-page'
import type { Tagged } from './jsonl-replay'
import { declineWords, displayedNotice, saveWords } from './interrupted-preview'
import { hasNativeStream, holdInterruptedWords } from './stream-delivery'
import { sessionWork } from './session-work'
import { sendToClient } from './session-io'
import { latestTurnMessage } from './submission-receipts'

export const TURN_INTERRUPTED = 'turn_interrupted'
const CAUSES = {
  server_restart: 'The Bridge server restarted, so this turn was interrupted.',
  chat_closed: 'The chat was closed before the reply finished.',
  app_closed: 'The app was closed, so this turn was interrupted.',
  computer_away: 'Your computer was not connected for over a minute, so this turn was interrupted.',
}

function noticesOf(transcript: string, strict = false): JsonlEntry[] {
  let raw: string
  try {
    raw = readIfPresent(() => fs.readFileSync(noticesFile(transcript), 'utf8')) ?? ''
  } catch (error) {
    if (strict) throw error
    return []
  }
  const out: JsonlEntry[] = []
  for (const line of raw.split('\n')) {
    try {
      const entry = line.trim() ? (JSON.parse(line) as JsonlEntry) : null
      if (entry?.type === 'system' && typeof entry.uuid === 'string') out.push(entry)
    } catch {
      // A torn append has no usable parent. Keep all complete notices.
    }
  }
  return out
}

// A second request can be in flight before its question reaches disk.
// Even an empty notice on the previous turn would hide its saved answer.
// A notice may follow the prompt itself or a later attachment in that turn.
function priorInterruptions(file: string) {
  const closed = new Set(
    noticesOf(file, true).flatMap((row) =>
      row.subtype === TURN_INTERRUPTED && row.parentUuid ? [row.parentUuid] : [],
    ),
  )
  if (!closed.size) return closed
  let found = false
  visitLinesBackwards(
    file,
    (line) => {
      if (!line.trim()) return false
      const row: ChatRow = JSON.parse(line)
      if (row.uuid && closed.has(row.uuid)) found = true
      return found || (!row.isSidechain && isPromptRow(row))
    },
    true,
  )
  return found ? undefined : closed
}

/** The chat's rows with its service notices after the record each follows;
 *  a notice whose record is not in this batch waits for the batch that has it. */
export function withBridgeNotices(transcript: string, entries: readonly JsonlEntry[]): JsonlEntry[] {
  const notices = noticesOf(transcript).filter((notice) => !entries.some((entry) => entry.uuid === notice.uuid))
  if (!notices.length) return [...entries]
  const out: JsonlEntry[] = []
  for (const entry of entries) {
    out.push(
      entry,
      ...notices
        .filter((notice) => notice.parentUuid && notice.parentUuid === entry.uuid)
        .map((row) => displayedNotice(transcript, row, (entry as Tagged)._pos)),
    )
  }
  return out
}

/** The notices of the rows a client holds up to `pos`: it may have been away as they were written, and its copy of
 *  the chat has only the transcript's own rows. */
export async function noticesBefore(transcript: string, pos: number): Promise<JsonlEntry[]> {
  const notices = noticesOf(transcript)
  if (!notices.length) return []
  const held = new Map((await readHistoryPage(transcript, pos)).records.map((row) => [row.uuid, (row as Tagged)._pos!]))
  return notices.flatMap((notice) => {
    const at = notice.parentUuid ? held.get(notice.parentUuid) : undefined
    return at === undefined ? [] : [displayedNotice(transcript, notice, at)]
  })
}

/** Called before a session is stopped. For one in a turn (or one whose agents work in the background): the
 *  function that records and sends its notice once its transcript is final; else undefined. */
export function interruptedTurn(
  session: PtySession,
  cause: keyof typeof CAUSES = 'server_restart',
  works = sessionWork(session) === 'turn',
): (() => void) | undefined {
  if (!works) return undefined
  const retry = latestTurnMessage(session)
  const collect = holdInterruptedWords(session)
  const nativeStream = hasNativeStream(session)
  return () => {
    const held = collect?.()
    const transcript = session.jsonlWatcher?.getFilePath()
    if (!transcript) {
      if (held) declineWords(session.id, 'no-journal')
      return
    }
    let closed: Set<string> | undefined
    if (nativeStream) {
      try {
        closed = priorInterruptions(transcript)
        if (!closed) return declineWords(session.id, 'question-closed')
      } catch {
        return declineWords(session.id, 'notices-unreadable')
      }
    }
    const extra = saveWords(transcript, session.id, held && { ...held, closed })
    const entry = {
      type: 'system',
      subtype: TURN_INTERRUPTED,
      reason: cause,
      level: 'error',
      content: CAUSES[cause],
      ...(retry ? { retry } : {}),
      uuid: randomUUID(),
      // A verified preview belongs on the question's page, even when
      // attachments are the last records with ids. Keep ordinary notices as before.
      parentUuid: extra?.interruptedPreview.question ?? lastUuidIn(transcript),
      ...(extra && { interruptedPreview: extra.interruptedPreview }),
      timestamp: new Date().toISOString(),
      sessionId: session.id,
    } as unknown as JsonlEntry
    try {
      appendRecord(noticesFile(transcript), extra ? { ...entry, proof: extra.proof } : entry)
      if (extra) lifecycleLog('interrupted_preview_saved', { sessionId: session.id })
    } catch (error) {
      if (extra) declineWords(session.id, 'notice-write-failed')
      warnLog('The interrupted-turn notice was not saved', {
        sessionId: session.id,
        code: (error as NodeJS.ErrnoException)?.code,
      })
    }
    sendToClient(session.ws, { type: 'jsonl:entries', entries: [entry] })
  }
}
