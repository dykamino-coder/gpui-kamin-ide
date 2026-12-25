// The external connectors as the chats get them: each chat's folder has its own
// set, a session is told its catalog when it signs in, and again when it changes.
import type { BrowserWindow } from '@kaminide/host-compat'
import { setExternalMcpManager } from './main/mcp/executor'
import { McpServerManager } from './main/mcp/manager'
import { mcpStartup } from './main/mcp/startup'
import type { TabManager } from './main/tab-manager'
import type { ConnectionManager } from './main/ws/kaminide-tab'

export class SessionConnectors {
  readonly manager: McpServerManager
  private readonly startup: ReturnType<typeof mcpStartup>

  constructor(window: BrowserWindow, tabs: TabManager) {
    this.manager = new McpServerManager(window)
    const folderOf = (tabId: string) => tabs.getTab(tabId)?.config.cwd
    setExternalMcpManager(this.manager, folderOf)
    tabs.onProjectOpened = cwd => this.manager.addProjectRoot(cwd)
    tabs.onProjectClosed = cwd => this.manager.removeProjectRoot(cwd)
    this.startup = mcpStartup(async () => {
      if (process.env.KAMIN_DISABLE_EXTERNAL_MCP !== '1') await this.manager.initAll()
    })
    tabs.hooks.whenExternalToolsReady = this.startup.beforeAdmission
    tabs.hooks.getExternalToolSchemas = cwd => this.schemas(cwd)
    this.manager.onToolsChanged = () => {
      for (const { id } of tabs.listTabs()) {
        const connection = tabs.getConnection(id)
        if (connection?.getExtendedState().status === 'authenticated') this.offer(connection, folderOf(id))
      }
    }
  }

  /** Always, with no tools too: the server tells "no servers" from "a server
   *  failed" by `servers` (start-report.ts). */
  offer(connection: ConnectionManager, cwd?: string): void {
    connection.sendRaw({ type: 'mcp:register-external-tools', tools: this.schemas(cwd), servers: this.manager.getStartReports(cwd) })
    connection.sendRaw({ type: 'mcp:register-external-content', ...this.manager.getExternalContentCatalog(cwd) })
  }

  dispose(): void {
    this.startup.dispose()
    this.manager.dispose()
  }

  private schemas(cwd?: string) {
    return this.manager.getExternalToolSchemas(cwd)
      .map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))
  }
}
