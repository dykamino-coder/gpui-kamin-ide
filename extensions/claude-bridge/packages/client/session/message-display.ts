import type { AssistantPart } from './assistant-parts.js'

/** Live MessageDisplay output. A row may join several independently identified
 * journal records. Keep the override off every record and replace text only
 * inside the part the hook was given, preserving reasoning, tools and images. */
export class MessageDisplay {
  private readonly overrides = new Map<string, { tab: string; text: string }>()
  private size = 0

  set(tab: string, uuid: string, text: string): boolean {
    if (!tab || !uuid || typeof text !== 'string' || text.length > 256 * 1024) return false
    const key = JSON.stringify([tab, uuid])
    this.remove(key)
    this.overrides.set(key, { tab, text })
    this.size += text.length
    while (this.overrides.size > 512 || this.size > 1024 * 1024) this.remove(this.overrides.keys().next().value!)
    return true
  }

  private remove(key: string): void {
    const old = this.overrides.get(key)
    if (!old) return
    this.size -= old.text.length
    this.overrides.delete(key)
  }

  clear(tab: string): void {
    for (const [key, entry] of this.overrides) if (entry.tab === tab) this.remove(key)
  }

  project<T extends AssistantPart<T>>(tab: string, row: T): T {
    if (!this.overrides.size || row.type !== 'assistant' || row.__streaming !== undefined) return row
    const content = row.message?.content
    if (!Array.isArray(content)) return row
    let offset = 0
    let result: unknown[] | undefined
    for (const part of row.__assistantParts ?? [row]) {
      const blocks = part.message?.content
      if (!Array.isArray(blocks)) continue
      const override = part.uuid && this.overrides.get(JSON.stringify([tab, part.uuid]))
      let replaced = false
      for (let i = 0; i < blocks.length; i++, offset++) {
        if (override && content[offset]?.type === 'text') {
          result ??= content.slice(0, offset)
          if (!replaced) result.push({ type: 'text', text: override.text })
          replaced = true
        } else result?.push(content[offset])
      }
    }
    if (!result || offset !== content.length) return row
    return { ...row, message: { ...row.message, content: result } }
  }
}
