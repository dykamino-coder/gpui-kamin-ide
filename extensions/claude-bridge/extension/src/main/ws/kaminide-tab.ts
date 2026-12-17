// KaminIDE's chat tab: the library's SessionTab (@kamin/bridge-client/host)
// over the `ws` socket, with what only this host does — its tools, shells,
// hooks, notices, skills, task journal and incident log.
import type { BrowserWindow } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import { SessionTab } from '@kamin/bridge-client/host/session-tab'
import type { HookResult, SessionTabPorts } from '@kamin/bridge-client/host/session-tab-ports'
import { TabHooks as LibraryTabHooks } from '@kamin/bridge-client/host/tab-hooks'
import { mcpDiagnostic } from '@kamin/bridge-client/node'
import type WebSocket from 'ws'
import { sessionHelpCard } from '@kamin/bridge-contracts/session-commands'
import { recordConversationIdentity } from '@kamin/bridge-host/incident-diagnostics'
import { SessionTodos } from '@kamin/bridge-host/shared/session-todos'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { backgroundShellSnapshot, disposeBackgroundShells, stopBackgroundShellForOwner } from '../mcp/tools/shell'
import { showOwnedNotice, tabConditionOwner } from '@kamin/bridge-host/main/notifications/toast-window'
import { refreshComponents } from '@kamin/bridge-host/main/sync/sync-client'
import { resolveWorkingDirectory } from '@kamin/bridge-host/main/utils/working-directory'
import { ClientCommands } from './client-commands'
import { hostTools } from './host-tools'
import { mcpExecutorJournal } from '@kamin/bridge-host/main/ws/mcp-executor-journal'
import { closeResumeChoice, offerResumeChoice } from '@kamin/bridge-host/main/ws/resume-notice'
import { relayQuestions, sessionSocket } from '@kamin/bridge-host/main/ws/session-socket'

export type { ExtendedConnectionState } from '@kamin/bridge-client/host/session-tab'
export type { DeletionResult, ExtendedStatus } from '@kamin/bridge-client/host'
type Skills = Parameters<typeof sessionHelpCard>[1]

/** What this host's tabs tell it, and what it supplies to them. */
export type TabHooks = LibraryTabHooks<ConnectionManager>

// The supervising kamin-host owns the cross-respawn generation and injects it into every child.
const parsedGeneration = Number.parseInt(process.env.KAMIN_EXTHOST_GENERATION ?? '0', 10)
const GENERATION = Number.isSafeInteger(parsedGeneration) && parsedGeneration >= 0 ? parsedGeneration : 0

/** Run a server's hook command here with the full PATH and environment. */
async function runHook(msg: any, cwd: string | undefined, tabId: string): Promise<HookResult> {
  let verifiedPluginRoot: string | undefined
  if (msg.codexToolHook) {
    const { verifyCodexToolHook } = await import('@kamin/bridge-host/main/hooks/verify-codex-tool-hook')
    verifiedPluginRoot = await verifyCodexToolHook(msg, msg.codexToolHook, cwd)
    msg = { ...msg, cwd, payload: { ...msg.payload, cwd }, env: { CLAUDE_BRIDGE_HOOK: '1' } }
  }
  const { handleMonitorTriggerCommand } = await import('@kamin/bridge-host/main/plugin-monitors')
  if (await handleMonitorTriggerCommand(tabId, String(msg.command ?? ''), msg.payload ?? {}, msg.pluginId))
    return { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }
  const { executeHook } = await import('@kamin/bridge-host/main/hooks/executor')
  return (await executeHook(msg, cwd, { verifiedPluginRoot })) as HookResult
}

/** This host's side of every tab. */
export const kaminTabPorts: SessionTabPorts<WebSocket, Skills> = {
  socket: sessionSocket,
  opened: relayQuestions,
  generation: GENERATION,
  recordIdentity: recordConversationIdentity,
  notices: {
    offerChoice: offerResumeChoice,
    closeChoice: closeResumeChoice,
    deliveryFailed: (tabId) =>
      void showOwnedNotice(
        tabConditionOwner(tabId, 'mcp-delivery'),
        'warning',
        'Bridge did not acknowledge a tool result. Delivery stopped; the session may still be waiting. Check the session and tool outcome before continuing.',
      ),
  },
  skills: (view, tabId) => ipcMain.invokeHandler('skills:list', { sender: view.webContents }, tabId) as Promise<Skills>,
  helpCard: sessionHelpCard,
  permissionRules: () => new PermissionManager(),
  tools: hostTools,
  runHook,
  journal: mcpExecutorJournal,
  todos: (entries) => new SessionTodos(entries as never),
  workingDirectory: (cwd) => resolveWorkingDirectory(cwd),
  commands: (tabId, publish, ask) => new ClientCommands(tabId, publish, ask),
  shells: {
    prewarm: () => import('@kamin/bridge-host/main/mcp/tools/shell-prewarm').then((m) => m.prewarmShellTools()),
    snapshot: backgroundShellSnapshot,
    stop: (tabId, owner, id) => void stopBackgroundShellForOwner(tabId, owner, id),
    disposeAll: disposeBackgroundShells,
  },
  refreshComponents: (config) => refreshComponents(config.serverUrl, config.token, config.cwd),
  results: { byteLength: (frame) => Buffer.byteLength(frame), diagnostic: mcpDiagnostic },
}

/** A KaminIDE chat tab: the library tab with this host's ports. */
export class ConnectionManager extends SessionTab<WebSocket> {
  declare readonly tabHooks: TabHooks
  constructor(
    config: ConnectionConfig,
    window: BrowserWindow,
    tabId: string,
    conversationId?: string,
    restoredPermission?: unknown,
    restoredSelection?: unknown,
    tabHooks: TabHooks = new LibraryTabHooks(),
  ) {
    super(config, window, tabId, kaminTabPorts, conversationId, restoredPermission, restoredSelection, tabHooks)
  }
}
