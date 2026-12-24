// A conversation keeps byte positions in its log: where a segment begins, up to
// which byte each engine holds the chat. Bridge only appends to the log, but
// the file is within reach of the user's hooks and scripts, and one that
// rewrites transcripts moves the rows under the positions. Before 6.3.276 the
// first engine switch of a chat with model marks also saved moved ones
// (switched-log.ts). Read from the middle of a row, every later switch failed.
//
// A position that is not the start of a row says nothing about what an engine
// holds. The engine is then offered the log from where it left the chat: the
// writers of all engines skip the rows their native session has.

import fs from 'node:fs'
import { warnLog } from '../logging'
import { saveManifest, type ConversationManifest } from './manifest'
import { wholeLinesEndOf } from './unified-log'

export function settlePositions(manifest: ConversationManifest, log: string): void {
  if (!fs.existsSync(log)) return
  const fd = fs.openSync(log, 'r')
  let moved = 0
  try {
    const size = fs.fstatSync(fd).size
    const rowStart = (pos: number): number => wholeLinesEndOf(fd, Math.min(pos, size))
    const holds = (pos: number | undefined): boolean => {
      const ok = pos === undefined || rowStart(pos) === pos
      if (!ok) moved++
      return ok
    }
    for (const s of manifest.segments) if (!holds(s.logStart)) s.logStart = rowStart(s.logStart!)
    manifest.segments.forEach((s, i) => {
      if (!holds(s.syncedTo)) s.syncedTo = Math.min(rowStart(s.syncedTo!), manifest.segments[i + 1]?.logStart ?? size)
      if (!holds(s.contextFrom)) s.contextFrom = rowStart(s.contextFrom!)
      if (s.syncDelivery && !(holds(s.syncDelivery.from) && holds(s.syncDelivery.to))) s.syncDelivery = null
      const native = s.nativeDelivery
      if (native && !native.file && !(holds(native.from) && holds(native.to)))
        s.nativeDelivery = { from: s.syncedTo ?? 0 }
      if (s.ownRanges) s.ownRanges = s.ownRanges.filter((r) => holds(r.from) && holds(r.to))
    })
  } finally {
    fs.closeSync(fd)
  }
  if (!moved) return
  warnLog('Conversation: the log was rewritten, its saved positions are found again', { id: manifest.id, moved })
  saveManifest(manifest)
}
