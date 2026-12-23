// The connectors the user switched off in Bridge. Claude Code has no such mark
// for a user's connector, so Bridge keeps the list in its own state.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { bridgeStatePath } from '../bridge-state'
import { readJsonFile, writeFileDurably } from '../durable-file'

type Named = Pick<ExternalMcpServerConfig, 'name' | 'sourceType' | 'projectRoot'>

const keyOf = (config: Named): string =>
  JSON.stringify([config.sourceType ?? 'claude-config', config.name, ...(config.projectRoot ? [config.projectRoot] : [])])

export class SwitchedOff {
  private keys: Set<string> | undefined

  private list(): Set<string> {
    if (this.keys) return this.keys
    let saved: unknown
    try {
      saved = readJsonFile(bridgeStatePath('mcp-switched-off.json'))
    } catch (error) {
      console.error('[MCP] The list of switched-off connectors could not be read:', error)
    }
    this.keys = new Set(Array.isArray(saved) ? saved.filter((key) => typeof key === 'string') : [])
    return this.keys
  }

  has(config: Named): boolean {
    return this.list().has(keyOf(config))
  }

  set(config: Named, off: boolean): void {
    const keys = this.list()
    if (keys.has(keyOf(config)) === off) return
    if (off) keys.add(keyOf(config))
    else keys.delete(keyOf(config))
    try {
      writeFileDurably(bridgeStatePath('mcp-switched-off.json'), JSON.stringify([...keys]))
    } catch (error) {
      console.error('[MCP] The switched-off connector could not be saved:', error)
    }
  }
}