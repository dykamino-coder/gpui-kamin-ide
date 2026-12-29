import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { replaceFile } from '../utils/replace-file'

export interface ShownMessage {
  uuid: string
  timestamp: string
  blocks: Map<number, string>
}

export function shownText(message: ShownMessage): string {
  return [...message.blocks]
    .sort(([a], [b]) => a - b)
    .map(([, text]) => text)
    .join('')
}

/** Delivery is monotonic, including repeated full stubs from a slower source. */
export function retainShown(previous: string, incoming: string): string {
  if (previous.includes(incoming)) return previous
  if (incoming.includes(previous)) return incoming
  return previous + incoming
}

export function readShown(entries: JsonlEntry[]): Map<string, ShownMessage> {
  const shown = new Map<string, ShownMessage>()
  for (const entry of entries) {
    if (entry?.type !== 'assistant' || entry.isSidechain || typeof entry.message?.id !== 'string') continue
    const content = entry.message.content
    const blocks = new Map<number, string>()
    if (typeof content === 'string') blocks.set(0, content)
    else if (Array.isArray(content))
      content.forEach((block, index) => {
        if (block?.type === 'text' && typeof block.text === 'string') blocks.set(index, block.text)
      })
    shown.set(entry.message.id, {
      uuid: entry.uuid ?? entry.message.id,
      timestamp: entry.timestamp ?? new Date().toISOString(),
      blocks,
    })
  }
  return shown
}

/** A retry keeps the saved cut, extended only by actual server delivery after
 * a rollback. A newer client/native snapshot alone cannot move that cut. */
export function freezeShown(
  session: Pick<PtySession, 'settingsDir'>,
  snapshot: unknown,
  delivered: Map<string, ShownMessage> = new Map(),
): Map<string, ShownMessage> {
  const input = snapshot as { turnId?: unknown; entries?: unknown } | undefined
  const shown = new Map([...delivered].map(([id, message]) => [id, { ...message, blocks: new Map(message.blocks) }]))
  if (!input || typeof input.turnId !== 'string' || !input.turnId || !Array.isArray(input.entries)) return shown
  const key = createHash('sha256').update(input.turnId).digest('hex')
  const file = session.settingsDir ? path.join(session.settingsDir, '.bridge-switch-cut.json') : undefined
  let entries = input.entries as JsonlEntry[]
  if (file && fs.existsSync(file)) {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { key: string; entries: JsonlEntry[] }
    if (saved.key === key) {
      for (const [id, message] of readShown(saved.entries)) {
        const prior = shown.get(id)
        shown.set(
          id,
          prior ? { ...message, blocks: new Map([[0, retainShown(shownText(message), shownText(prior))]]) } : message,
        )
      }
      // The persisted source is authoritative; merge no retry snapshot.
      entries = []
    }
  }
  for (const [id, message] of readShown(entries)) {
    const prior = shown.get(id)
    shown.set(
      id,
      prior ? { ...prior, blocks: new Map([[0, retainShown(shownText(prior), shownText(message))]]) } : message,
    )
  }
  if (file) {
    const entries = [...shown].map(([id, message]) => ({
      type: 'assistant',
      uuid: message.uuid,
      timestamp: message.timestamp,
      message: { id, role: 'assistant', content: [{ type: 'text', text: shownText(message) }] },
    }))
    replaceFile(file, JSON.stringify({ key, entries }))
  }
  return shown
}
