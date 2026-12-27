// Bridge notices a Claude transcript must not end with.
//
// `claude --resume` answers a transcript whose last row is not an assistant's:
// it adds `No response requested.` in the model's name and sends it with the
// next request. A switch notice delivered on the way back to Claude is that
// last row. So the notices at the end of a delivery are held next to the
// transcript and go with the next user message; when other turns are delivered
// first, they are written before those turns, in their place.

import { readIfPresent } from '../utils/file-state'
import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { warnLog } from '../logging'
import { nativeTranscriptPath } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { replaceFile } from '../utils/replace-file'

export interface HeldNotice {
  uuid: string
  timestamp: string
  role: 'user'
  meta: true
  content: string
}

export const heldNoticesPath = (transcript: string): string => `${transcript}.bridge-notices.json`

export function readHeldNotices(transcript: string): HeldNotice[] {
  const bytes = readIfPresent(() => fs.readFileSync(heldNoticesPath(transcript), 'utf8'))
  if (bytes === undefined) return []
  try {
    return decodeNotices(bytes)
  } catch {
    const file = heldNoticesPath(transcript)
    const saved = file + '.damaged-' + randomUUID()
    fs.renameSync(file, saved)
    warnLog('Damaged held notices set aside', { saved: path.basename(saved) })
    return []
  }
}

function decodeNotices(bytes: string): HeldNotice[] {
  const saved: unknown = JSON.parse(bytes)
  if (!Array.isArray(saved)) throw new Error('Invalid held notices')
  return saved.map(({ uuid, timestamp, content }: Partial<HeldNotice>) => {
    if (typeof uuid !== 'string' || typeof timestamp !== 'string' || typeof content !== 'string')
      throw new Error('Invalid held notice')
    return { uuid, timestamp, role: 'user', meta: true, content }
  })
}

export function writeHeldNotices(transcript: string, notices: readonly HeldNotice[]): void {
  const file = heldNoticesPath(transcript)
  if (notices.length === 0) return fs.rmSync(file, { force: true })
  replaceFile(file, JSON.stringify(notices))
}

/** The turns to write now, and the notices after the last of them. */
export function splitHeldNotices<T extends { role: string; meta?: boolean; content: unknown }>(
  turns: readonly T[],
): { written: T[]; held: HeldNotice[] } {
  const isNotice = (t: T) => t.role === 'user' && t.meta === true && typeof t.content === 'string'
  let end = turns.length
  while (end > 0 && isNotice(turns[end - 1]!)) end--
  return { written: turns.slice(0, end), held: turns.slice(end) as unknown as HeldNotice[] }
}

const bySession = new WeakMap<PtySession, { transcript: string; notices: HeldNotice[] }>()

/** A CLI was started on the transcript: its next user message carries what is held. */
export function carryHeldNotices(session: PtySession, nativeId: string | null | undefined): void {
  const transcript = nativeId ? nativeTranscriptPath({ settingsDir: session.settingsDir, nativeId }) : null
  const notices = transcript ? readHeldNotices(transcript) : []
  if (transcript && notices.length > 0) bySession.set(session, { transcript, notices })
}

/** The texts the session's next user message carries, and their removal once it was accepted. */
export function heldNoticesOf(session: PtySession): { texts: string[]; accepted: () => void } {
  const state = bySession.get(session)
  if (!state) return { texts: [], accepted: () => {} }
  return {
    texts: state.notices.map((n) => n.content),
    accepted: () => {
      if (!bySession.delete(session)) return
      writeHeldNotices(state.transcript, [])
    },
  }
}
