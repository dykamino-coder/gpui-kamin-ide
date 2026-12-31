import { createHash, hash } from 'node:crypto'
import type { ChatRow } from '@kamin/bridge-client/chat-view'

export type Prefix = { size: number; digest: string }

export function matchesPrefix(bytes: Buffer, prefix: Prefix, start = 0) {
  return prefix.size <= bytes.length && hash('sha256', bytes.subarray(start, prefix.size)) === prefix.digest
}

export function placeholder(row: ChatRow) {
  if (row.type !== 'assistant' || row.message?.model !== '<synthetic>') return false
  const content = row.message.content
  const text =
    typeof content === 'string'
      ? content
      : content?.length === 1 && content[0]?.type === 'text'
        ? content[0].text
        : undefined
  return text?.trim() === 'No response requested.'
}

// Resume may republish the journal without synthetic non-message ids.
// Seal the exact alternative bytes too, including only those parent links
// that point through a removed placeholder. Never edit the journal here.
export class ResumedPrefix {
  private parents = new Map<string, string | null>()
  private digest?: ReturnType<typeof createHash>
  private from = 0
  private size = 0

  constructor(private bytes: Buffer) {}

  observe(row: ChatRow, start: number, end: number) {
    const link = row.parentUuid
    const parent = link ? this.parents.get(link) : undefined
    const id = row.message?.id
    const drop = id && !id.startsWith('msg_') && placeholder(row) && row.uuid
    if (drop) this.parents.set(drop, parent === undefined ? (link ?? null) : parent)
    else if (parent === undefined) return
    this.digest ??= createHash('sha256')
    this.digest.update(this.bytes.subarray(this.from, start))
    this.size += start - this.from
    this.from = end
    if (!drop) {
      const changed = JSON.stringify({ ...row, parentUuid: parent }) + '\n'
      this.digest.update(changed)
      this.size += Buffer.byteLength(changed)
    }
  }

  finish(): Prefix | undefined {
    if (!this.digest) return
    this.digest.update(this.bytes.subarray(this.from))
    return { size: this.size + this.bytes.length - this.from, digest: this.digest.digest('hex') }
  }
}
