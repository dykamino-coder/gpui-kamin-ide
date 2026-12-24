// The connectors the user switched off in Bridge. Claude Code has no such mark
// for a user's connector, so Bridge keeps the list in its own state.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { SavedKeys } from './saved-keys'

type Named = Pick<ExternalMcpServerConfig, 'name' | 'sourceType' | 'projectRoot'>

const keyOf = (config: Named): string =>
  JSON.stringify([config.sourceType ?? 'claude-config', config.name, ...(config.projectRoot ? [config.projectRoot] : [])])

export class SwitchedOff {
  private readonly saved = new SavedKeys('mcp-switched-off.json')

  has(config: Named): boolean {
    return this.saved.has(keyOf(config))
  }

  set(config: Named, off: boolean): void {
    this.saved.set(keyOf(config), off)
  }
}