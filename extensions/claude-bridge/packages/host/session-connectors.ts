// The external connectors as the chats get them: each chat's folder has its own
// set, a session is told its catalog when it signs in, and again when it changes.
import type { BrowserWindow } from '@kaminide/host-compat'
import { setExternalMcpManager } from './main/mcp/executor'
import { McpServerManager } from './main/mcp/manager'
import { mcpStartup } from './main/mcp/startup'
import type { TabManager } from './main/tab-manager'
import type { Tab } from './main/tabs/tab'
import type { CatalogLookup } from './main/mcp/folder-catalog'

export class SessionConnectors {
  readonly manager: McpServerManager
  private readonly startup: ReturnType<typeof mcpStartup>

  constructor(window: BrowserWindow, private readonly tabs: TabManager) {
    this.manager = new McpServerManager(window)
    const folderOf = (tabId: string) => tabs.getTab(tabId)?.config.cwd
    setExternalMcpManager(this.manager, folderOf)
    tabs.onProjectOpened = cwd => this.manager.addProjectRoot(cwd)
    tabs.onProjectClosed = cwd => this.manager.removeProjectRoot(cwd)
    this.startup = mcpStartup(async () => {
      if (process.env.KAMIN_DISABLE_EXTERNAL_MCP !== '1') await this.manager.initAll()
    })
    tabs.hooks.whenExternalToolsReady = this.startup.beforeAdmission
    tabs.hooks.getExternalToolSchemas = cwd => this.manager.catalog(cwd).tools
    this.manager.onToolsChanged = lookup => {
      for (const { id } of tabs.listTabs()) {
        const tab = tabs.getTab(id)
        if (tab?.connection.getExtendedState().status === 'authenticated') this.offer(tab, lookup)
      }
    }
  }

  /** Always, with no tools too: the server tells "no servers" from "a server
   *  failed" by `servers` (start-report.ts). */
  offer(tab: Tab, lookup: CatalogLookup = folder => this.manager.catalog(folder)): void {
    const { connection, id, config } = tab
    if (this.tabs.getConnection(id) !== connection) return
    const { tools, servers, content } = lookup(config.cwd)
    connection.sendRaw({ type: 'mcp:register-external-tools', tools, servers })
    if (this.tabs.getConnection(id) === connection)
      connection.sendRaw({ type: 'mcp:register-external-content', ...content })
  }

  dispose(): void {
    this.startup.dispose()
    this.manager.dispose()
  }
}
