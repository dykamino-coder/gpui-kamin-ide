// A turn the server's own restart cut ends with a service row: "the server
// restarted, the turn was interrupted". The server knows the fact only while
// it shuts down, so it records the row then, next to the chat's transcript in a
// Bridge sidecar (`<transcript>.bridge-notices.jsonl`), and sends it to a
// client still connected. Every replay of the chat shows the row after the last
// record the turn wrote; it never enters the transcript, so no engine reads it.
// The chat draws it as an error-level system row (TurnErrorNotice) and offers
// to send the turn's message again (contracts turn-retry.ts).
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { lastUuidIn } from '../conversation/unified-log'
import { warnLog } from '../logging'
import { sessionCliControl } from './session-cli-control'
import { sendToClient } from './session-io'
import { freezeTurnState } from './session-publication'
import { latestTurnMessage } from './submission-receipts'

export const TURN_INTERRUPTED = 'turn_interrupted'
const SUFFIX = '.bridge-notices.jsonl'
const TEXT = 'The Bridge server restarted, so this turn was interrupted.'

function noticesOf(transcript: string): JsonlEntry[] {
  let raw: string
  try {
    raw = fs.readFileSync(transcript + SUFFIX, 'utf8')
  } catch {
    return []
  }
  const out: JsonlEntry[] = []
  for (const line of raw.split('\n')) {
    try {
      const entry = line.trim() ? (JSON.parse(line) as JsonlEntry) : null
      if (entry?.type === 'system' && typeof entry.uuid === 'string') out.push(entry)
    } catch {
      /* a torn line */
    }
  }
  return out
}

/** The chat's rows with its service notices after the record each follows;
 *  a notice whose record is not in this batch waits for the batch that has it. */
export function withBridgeNotices(transcript: string, entries: readonly JsonlEntry[]): JsonlEntry[] {
  const notices = noticesOf(transcript).filter((notice) => !entries.some((entry) => entry.uuid === notice.uuid))
  if (!notices.length) return [...entries]
  const out: JsonlEntry[] = []
  for (const entry of entries) {
    out.push(entry, ...notices.filter((notice) => notice.parentUuid && notice.parentUuid === entry.uuid))
  }
  return out
}

/** Called as the shutdown starts to end a session. For one in a turn: the function
 *  that records and sends its notice once its transcript is final; else undefined. */
export function interruptedTurn(session: PtySession): (() => void) | undefined {
  const work = session.agentInput?.liveWork?.() ?? sessionCliControl(session)?.liveWork()
  freezeTurnState(session.id)
  if (work !== 'turn') return undefined
  const retry = latestTurnMessage(session)
  return () => {
    const transcript = session.jsonlWatcher?.getFilePath()
    if (!transcript) return
    const entry = {
      type: 'system',
      subtype: TURN_INTERRUPTED,
      reason: 'server_restart',
      level: 'error',
      content: TEXT,
      ...(retry ? { retry } : {}),
      uuid: randomUUID(),
      parentUuid: lastUuidIn(transcript),
      timestamp: new Date().toISOString(),
      sessionId: session.id,
    } as unknown as JsonlEntry
    try {
      fs.appendFileSync(transcript + SUFFIX, JSON.stringify(entry) + '\n', { mode: 0o600 })
    } catch (error) {
      warnLog('Shutdown: the interrupted-turn notice was not saved', { sessionId: session.id, error: String(error) })
    }
    sendToClient(session.ws, { type: 'jsonl:entries', entries: [entry] })
  }
}
