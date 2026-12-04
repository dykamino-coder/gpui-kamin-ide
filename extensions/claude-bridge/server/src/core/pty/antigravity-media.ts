import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ContentBlock } from '../../shared/jsonl-types'

/** Native media are offloaded beneath this conversation, never arbitrary file URIs. */
export function antigravityMedia(
  input: string,
  row: Record<string, unknown>,
  diagnostic: (reason: string) => void,
  waitForMedia = false,
): ContentBlock[] {
  if (!Array.isArray(row.media)) return []
  const blocks: ContentBlock[] = []
  let remaining = 4 * 1024 * 1024
  for (const item of row.media) {
    try {
      if (!item || typeof item !== 'object' || typeof item.uri !== 'string' || typeof item.mime_type !== 'string')
        throw new Error()
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(item.mime_type)) throw new Error()
      if (!Number.isSafeInteger(row.step_index) || Number(row.step_index) < 0) throw new Error()
      const expected = path.resolve(fs.realpathSync(path.dirname(input)), '..', 'steps', String(row.step_index))
      const requested = fileURLToPath(item.uri)
      const requestedRelative = path.relative(expected, requested)
      if (!requestedRelative || requestedRelative.startsWith('..') || path.isAbsolute(requestedRelative))
        throw new Error()
      const root = fs.realpathSync(expected)
      if (root !== expected) throw new Error()
      const file = fs.realpathSync(requested)
      const relative = path.relative(root, file)
      if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error()
      const stat = fs.statSync(file)
      if (!stat.isFile() || stat.size > remaining) throw new Error()
      const data = fs.readFileSync(file)
      if (data.length > remaining) throw new Error()
      remaining -= data.length
      blocks.push({
        type: 'image',
        source: { type: 'base64', media_type: item.mime_type, data: data.toString('base64') },
      })
    } catch (error) {
      // The native step can precede its offloaded file. Journal import must
      // retry that row, rather than persist an irreversible text replacement.
      if (waitForMedia && (error as NodeJS.ErrnoException).code === 'ENOENT') throw error
      diagnostic('native tool media unavailable or outside the conversation step')
      blocks.push({ type: 'text', text: 'Native tool media unavailable in the conversation journal.' })
    }
  }
  return blocks
}
