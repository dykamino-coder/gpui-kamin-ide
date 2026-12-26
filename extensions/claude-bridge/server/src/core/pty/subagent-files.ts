import fsp from 'node:fs/promises'
import path from 'node:path'
import { readAgentBinding, type AgentBinding } from '../project-sessions/agent-metadata'

const META_SUFFIX = '.meta.json'
const MAX_BINDINGS = 512
const BATCH = 16

/** Call ids are scoped to a native segment. Only one selection is searched at a
 * time per reader. A cached filename is a hint, never authority for a new read. */
export class SubagentFiles {
  private directory?: string
  private bindings = new Map<string, AgentBinding>()

  clear(): void {
    this.bindings.clear()
    this.directory = undefined
  }

  known(call: string): string | undefined {
    for (const [base, binding] of this.bindings) if (binding.toolUseId === call) return base
    return undefined
  }

  async resolve(dir: string, selected: string, live: () => boolean): Promise<string | null> {
    if (dir !== this.directory) {
      this.directory = dir
      this.bindings.clear()
    }
    if (!selected.startsWith('toolu_')) return selected
    if (!/^toolu_[A-Za-z0-9_-]{1,154}$/.test(selected) || !live()) return null
    const read = (base: string) => readAgentBinding(path.join(dir, base + META_SUFFIX), this.bindings.get(base))
    const known = this.known(selected)
    if (known) {
      const meta = await readAgentBinding(path.join(dir, known + META_SUFFIX))
      if (!live()) return null
      if (meta?.toolUseId === selected) return known
      this.bindings.delete(known)
    }
    const names = await fsp.readdir(dir).catch(() => [])
    const batch: string[] = []
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!
      if (/^agent-[A-Za-z0-9_-]{1,154}\.meta\.json$/.test(name)) batch.push(name.slice(0, -META_SUFFIX.length))
      if (batch.length < BATCH && i + 1 < names.length) continue
      if (!live()) return null
      const metadata = await Promise.all(batch.map(read))
      if (!live()) return null
      for (const [index, meta] of metadata.entries()) {
        const base = batch[index]!
        if (!meta) {
          this.bindings.delete(base)
          continue
        }
        if (meta === this.bindings.get(base) && meta.toolUseId !== selected) continue
        this.bindings.delete(base)
        if (this.bindings.size >= MAX_BINDINGS) this.bindings.delete(this.bindings.keys().next().value!)
        this.bindings.set(base, meta)
        if (meta.toolUseId === selected) return base
      }
      batch.length = 0
    }
    return null
  }
}
