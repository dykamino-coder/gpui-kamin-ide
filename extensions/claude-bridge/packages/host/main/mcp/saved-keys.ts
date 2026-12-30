// A list of marks the user gave connectors in Bridge, kept in its own state file.
import { bridgeStatePath } from '../bridge-state'
import { enqueueState, jsonChunks, replaceFile } from '../../state-writer'
import { readForUpdate, readJsonFile, UnreadableStateError } from '../durable-file'

function decode(file: string, value: unknown): Set<string> {
  if (!Array.isArray(value) || !value.every(key => typeof key === 'string')) {
    throw new UnreadableStateError(file, new Error('expected a list of keys'), true)
  }
  return new Set(value)
}

export class SavedKeys {
  private keys: Set<string> | undefined

  constructor(private readonly file: string) {}

  has(key: string, unavailable = false): boolean {
    if (!this.keys) {
      const file = bridgeStatePath(this.file)
      try {
        const saved = readJsonFile(file)
        this.keys = saved === undefined ? new Set() : decode(file, saved)
      } catch (error) {
        console.error(`[MCP] ${this.file} could not be read:`, error)
        return unavailable
      }
    }
    return this.keys.has(key)
  }

  private batch?: Map<string, boolean>

  /** Keep uncommitted approvals invisible to scans. Apply each batch to
   * the last successful set, so a failure cannot leak into a later save. */
  set(...changes: [string, boolean][]): Promise<void> {
    const file = bridgeStatePath(this.file)
    const batch = this.batch ??= new Map<string, boolean>()
    for (const [key, on] of changes) batch.set(key, on)
    return enqueueState(file, async () => {
      this.batch = undefined
      try {
        const next = await readForUpdate(file, value => decode(file, value)) ?? new Set<string>()
        if ([...batch].every(([key, on]) => next.has(key) === on)) {
          this.keys = next
          return
        }
        for (const [key, on] of batch) {
          if (on) next.add(key)
          else next.delete(key)
        }
        await replaceFile(file, jsonChunks([...next]))
        this.keys = next
      } catch (error) {
        console.error(`[MCP] ${this.file} could not be saved:`, error)
        throw error
      }
    }, batch)
  }
}
