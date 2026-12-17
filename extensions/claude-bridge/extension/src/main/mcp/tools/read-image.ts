import { promises as fsp, type Stats } from 'node:fs'
import { READ_FLAGS, readVersion, sameRevision } from '@kamin/bridge-host/bounded-file'
import type { ToolCallContext } from '@kamin/bridge-host/main/mcp/tool-context'
import { errorResult, type McpResult } from '@kamin/bridge-host/main/mcp/tool-result'
import { formatKb } from './read-format'

export async function readImage(path: string, ext: string, stat: Stats, context?: ToolCallContext): Promise<McpResult> {
  const mimeType = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : 'image/' + ext.slice(1)
  const block = { type: 'image', data: '', mimeType }
  const result = { content: [block] }
  // Base64 is ASCII and needs no JSON escaping. Reject before allocating either buffer.
  const limit = context?.resultByteLimit
  if (limit !== undefined && 4 * Math.ceil(stat.size / 3) + JSON.stringify(result).length > limit) {
    return errorResult('Image exceeds the ' + formatKb(limit) + ' response limit after base64 encoding. Resize or crop the image and retry.')
  }

  const signal = context?.signal
  signal?.throwIfAborted()
  const file = await fsp.open(path, READ_FLAGS)
  try {
    const changed = () => errorResult('Image changed during Read. Read it again.')
    const current = await file.stat()
    if (!current.isFile() || !sameRevision(current, stat)) return changed()
    signal?.throwIfAborted()
    const bytes = await readVersion(file, stat.size, signal)
    if (!bytes || !sameRevision(await file.stat(), stat)) return changed()
    signal?.throwIfAborted()
    block.data = bytes.toString('base64')
    return result
  } finally { await file.close() }
}
