// A list of marks the user gave connectors in Bridge, kept in its own state file.
import { bridgeStatePath } from '../bridge-state'
import { readJsonFile, writeFileDurably } from '../durable-file'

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

  set(key: string, on: boolean): void {
    const keys = this.list()
    if (keys.has(key) === on) return
    if (on) keys.add(key)
    else keys.delete(key)
    try {
      writeFileDurably(bridgeStatePath(this.file), JSON.stringify([...keys]))
    } catch (error) {
      console.error(`[MCP] ${this.file} could not be saved:`, error)
    }
  }
}