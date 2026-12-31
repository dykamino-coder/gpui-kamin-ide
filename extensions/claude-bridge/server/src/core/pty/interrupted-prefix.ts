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

// A bounded repair can leave earlier placeholders untouched. Compare the
// saved and actual prefixes in the same form: skip only these placeholders
// and follow their parent links. No assumption about the repair window.
// On replay the sealed length is in normalized bytes, independent of how
// many original rows the repair kept. Later turns stay outside the digest.
export class ResumedPrefix {
  private parents = new Map<string, string | null>()
  private digest?: ReturnType<typeof createHash>
  private from = 0
  private size = 0

  constructor(
    private bytes: Buffer,
    private limit = Infinity,
  ) {}

  observe(row: ChatRow, start: number, end: number) {
    if (this.size + start - this.from >= this.limit) return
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
    if (!this.digest && this.limit === Infinity) return
    const end = Math.min(this.bytes.length, this.from + this.limit - this.size)
    if (end < this.from || this.bytes[end - 1] !== 10) return
    this.digest ??= createHash('sha256')
    this.digest.update(this.bytes.subarray(this.from, end))
    return { size: this.size + end - this.from, digest: this.digest.digest('hex') }
  }
}
