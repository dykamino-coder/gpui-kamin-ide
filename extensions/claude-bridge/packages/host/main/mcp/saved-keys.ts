// A list of marks the user gave connectors in Bridge, kept in its own state file.
import { bridgeStatePath } from '../bridge-state'
import { enqueueState, jsonChunks, replaceFile } from '../../state-writer'
import { readJsonFile } from '../durable-file'

export class SavedKeys {
  private keys: Set<string> | undefined

  constructor(private readonly file: string) {}

  private list(): Set<string> {
    if (this.keys) return this.keys
    let saved: unknown
    try {
      saved = readJsonFile(bridgeStatePath(this.file))
    } catch (error) {
      console.error(`[MCP] ${this.file} could not be read:`, error)
    }
    this.keys = new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : [])
    return this.keys
  }

  has(key: string): boolean {
    return this.list().has(key)
  }

  private batch?: Map<string, boolean>

  /** Keep uncommitted approvals invisible to scans. Apply each batch to
   * the last successful set, so a failure cannot leak into a later save. */
  set(...changes: [string, boolean][]): Promise<void> {
    const keys = this.list()
    if (!this.batch && !this.saving && changes.every(([key, on]) => keys.has(key) === on)) return Promise.resolve()
    const file = bridgeStatePath(this.file)
    const batch = this.batch ??= new Map<string, boolean>()
    for (const [key, on] of changes) batch.set(key, on)
    return enqueueState(file, async () => {
      this.batch = undefined
      this.saving = true
      try {
        const next = new Set(keys)
        for (const [key, on] of batch) {
          if (on) next.add(key)
          else next.delete(key)
        }
        await replaceFile(file, jsonChunks([...next]))
        keys.clear()
        for (const key of next) keys.add(key)
      } catch (error) {
        console.error(`[MCP] ${this.file} could not be saved:`, error)
        throw error
      } finally { this.saving = false }
    }, batch)
  }
  private saving = false
}
