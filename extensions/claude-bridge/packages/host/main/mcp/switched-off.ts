// The connectors the person switched on or off in Bridge. The files of plugins
// and projects are not Bridge's to write, so it keeps the marks in its own state.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { SavedKeys } from './saved-keys'

type Named = Pick<ExternalMcpServerConfig, 'name' | 'sourceType' | 'projectRoot' | 'offInFile'>

// Older versions wrote `claude-config` for the person's own.
const keyOf = ({ sourceType = 'user', name, projectRoot }: Named): string =>
  JSON.stringify([sourceType === 'user' ? 'claude-config' : sourceType, name, ...(projectRoot ? [projectRoot] : [])])
const onKey = (config: Named): string => `on ${keyOf(config)}`

export class SwitchedOff {
  private readonly saved = new SavedKeys('mcp-switched-off.json')

  has(config: Named): boolean {
    return this.saved.has(keyOf(config)) || (config.offInFile === true && !this.saved.has(onKey(config)))
  }

  set(config: Named, off: boolean): void {
    this.saved.set(keyOf(config), off)
    this.saved.set(onKey(config), !off && config.offInFile === true)
  }

  forget(config: Named): void {
    this.saved.set(keyOf(config), false)
    this.saved.set(onKey(config), false)
  }
}
