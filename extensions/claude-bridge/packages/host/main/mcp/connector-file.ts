// Bridge's writes of connectors into ~/.claude.json, one after another: a lost
// write would drop the user's connector at the next start.
import type { ExternalMcpServerConfig } from '../../shared/types'
import { configToClaudeJsonEntry, mutateClaudeJson, removeEntry, saveEntry } from './claude-json'
import { getMcpStore } from './state-persistence'

export class ConnectorFile {
  private last: Promise<void> = Promise.resolve()

  constructor() {
    this.migrateLegacy()
  }

  /** Resolves when every write asked for so far is on disk or has failed. */
  settled(): Promise<void> {
    return this.last
  }

  /** One connector's own entry. A plugin's or a project's is not ours to write. */
  save(config: ExternalMcpServerConfig | undefined, options: { create?: boolean; oldName?: string } = {}): void {
    if (!config || config.sourceType === 'plugin' || config.sourceType === 'project') return
    this.queue(() => saveEntry(config, { create: options.create ?? false, oldName: options.oldName }))
  }

  remove(name: string): void {
    this.queue(() => removeEntry(name))
  }

  /** Writes a new connector; rejects when `refuse` throws for the names already there. */
  async add(config: Omit<ExternalMcpServerConfig, 'id'>, refuse: (names: string[]) => void): Promise<void> {
    const write = this.last.then(() => mutateClaudeJson(servers => {
      refuse(Object.keys(servers))
      // `__proto__` is a possible name: define, never assign.
      Object.defineProperty(servers, config.name, {
        value: configToClaudeJsonEntry({ ...config, id: '' }), enumerable: true, configurable: true, writable: true,
      })
    }))
    this.last = write.catch(() => {}) // Reported to the caller below.
    await write
  }

  private queue(write: () => Promise<void>): void {
    this.last = this.last.then(write).catch(err => console.error('[MCP] Failed to save ~/.claude.json:', err))
  }

  /** Connectors added by hand once lived in a store of Bridge's own. They move
   *  into ~/.claude.json, which Claude Code reads too, and the store is emptied. */
  private migrateLegacy(): void {
    const legacy = (getMcpStore().get('mcpServers') ?? []).filter(c => !c.autoDiscovered)
    if (!legacy.length) return
    this.last = mutateClaudeJson(servers => {
      for (const config of legacy) if (!servers[config.name]) servers[config.name] = configToClaudeJsonEntry(config)
    }).then(() => {
      getMcpStore().set('mcpServers', [])
      console.log(`[MCP] Migrated ${legacy.length} legacy manual server(s) to ~/.claude.json`)
    }).catch(err => console.error('[MCP] Migration failed:', err))
  }
}
