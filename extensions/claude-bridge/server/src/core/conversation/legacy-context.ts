import fs from 'node:fs'
import { createHash } from 'node:crypto'
import { StringDecoder } from 'node:string_decoder'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { lineEngine } from '@kamin/bridge-contracts/engine-accounting'
import type { LegacyContextReceipt } from '../engine/handoff-source'
import { saveManifest, type ConversationManifest } from './manifest'
import type { LogItem } from './unified-log'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const texts = (entry: JsonlEntry): string[] => {
  const content = entry.message?.content
  return typeof content === 'string' ? [content] : (content ?? []).flatMap((b) => (b.type === 'text' ? [b.text] : []))
}

/** Scan forward only until the first matching user turn. A migration must
 * not allocate the rest of a possibly hundred-megabyte native history. */
function firstUser(log: string, from: number, to: number, engine: string, nativeId: string): JsonlEntry | undefined {
  const fd = fs.openSync(log, 'r')
  const decoder = new StringDecoder('utf8')
  const chunk = Buffer.alloc(64 * 1024)
  let pending = ''
  try {
    while (from < to) {
      const n = fs.readSync(fd, chunk, 0, Math.min(chunk.length, to - from), from)
      if (!n) break
      from += n
      pending += decoder.write(chunk.subarray(0, n))
      let end: number
      while ((end = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        let entry: JsonlEntry
        try {
          entry = JSON.parse(line)
        } catch {
          continue
        }
        if (
          entry.type === 'user' &&
          !entry.isSidechain &&
          lineEngine(entry) === engine &&
          entry.sessionId === nativeId &&
          texts(entry).length
        )
          return entry
      }
    }
  } finally {
    fs.closeSync(fd)
  }
}

/** Old Bridge persisted the exact injected byte count on the segment. Match
 * ONLY that suffix in its first native user turn and the exact conversation
 * footer. Cache the UUID/hash so identical literal XML elsewhere survives. */
export function legacyContextReceipts(manifest: ConversationManifest, log: string): LegacyContextReceipt[] {
  let changed = false
  let size = 0
  try {
    size = fs.statSync(log).size
  } catch {
    return []
  }
  manifest.segments.forEach((segment, index) => {
    if (segment.legacyContext !== undefined || !segment.contextBytes || !segment.nativeId) return
    const entry = firstUser(
      log,
      segment.logStart ?? 0,
      manifest.segments[index + 1]?.logStart ?? size,
      segment.engine,
      segment.nativeId,
    )
    if (!entry) return // The first turn may not have arrived yet.
    segment.legacyContext = null
    for (const text of texts(entry)) {
      const bytes = Buffer.from(text)
      const start = bytes.length - segment.contextBytes
      const suffix = bytes.subarray(Math.max(0, start)).toString('utf8')
      if (
        start < 2 ||
        bytes.subarray(start - 2, start).toString() !== '\n\n' ||
        !suffix.startsWith('<bridge-context>\nBridge note, not written by the user:') ||
        !suffix.endsWith('</bridge-context>') ||
        !suffix.includes(`<history-note>\nConversation id: ${manifest.id}\n`) ||
        !entry.uuid
      )
        continue
      segment.legacyContext = { uuid: entry.uuid, bytes: segment.contextBytes, sha256: sha256(suffix) }
      break
    }
    changed = true
  })
  if (changed) saveManifest(manifest)
  return manifest.segments.flatMap((s) =>
    s.nativeId && s.legacyContext ? [{ ...s.legacyContext, engine: s.engine, nativeId: s.nativeId }] : [],
  )
}

/** Project, never rewrite the user's archive. Every check is exact and a
 * second projection is a no-op. */
export function stripLegacyContexts(
  items: readonly LogItem[],
  receipts: readonly LegacyContextReceipt[] = [],
): LogItem[] {
  return items.map((item) => {
    const e = item.entry
    const receipt = receipts.find((r) => r.uuid === e.uuid && r.nativeId === e.sessionId && r.engine === lineEngine(e))
    if (!receipt || e.type !== 'user' || !e.message) return item
    const strip = (text: string) => {
      const bytes = Buffer.from(text),
        start = bytes.length - receipt.bytes
      if (start < 2 || bytes.subarray(start - 2, start).toString() !== '\n\n') return text
      if (sha256(bytes.subarray(start).toString('utf8')) !== receipt.sha256) return text
      return bytes.subarray(0, start - 2).toString('utf8')
    }
    const before = e.message.content
    const content =
      typeof before === 'string'
        ? strip(before)
        : before?.map((b) => (b.type === 'text' ? { ...b, text: strip(b.text) } : b))
    return { ...item, entry: { ...e, message: { ...e.message, content } } }
  })
}
