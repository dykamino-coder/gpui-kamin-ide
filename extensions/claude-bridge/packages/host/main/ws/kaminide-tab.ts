// KaminIDE's chat tab: the library's SessionTab (@kamin/bridge-client/host)
// over the `ws` socket, with what only this host does — its tools, shells,
// hooks, notices, skills, task journal and incident log.
import type { BrowserWindow } from '@kaminide/host-compat'
import { ipcMain } from '@kaminide/host-compat'
import {
  SessionTab,
  type HookResult,
  type SessionTabPorts,
  TabHooks as LibraryTabHooks,
} from '@kamin/bridge-client/host'
import { mcpDiagnostic } from '@kamin/bridge-client/node'
import type WebSocket from 'ws'
import { sessionHelpCard } from '@kamin/bridge-contracts/session-commands'
import { recordConversationIdentity } from '../../incident-diagnostics'
import { SessionTodos } from '../../shared/session-todos'
import type { ConnectionConfig } from '../../shared/types'
import { hostGeneration, hostOrder } from '../host-generation'
import { PermissionManager } from '../mcp/permission-manager'
import { backgroundShellSnapshot, disposeBackgroundShells, stopBackgroundShellForOwner } from '../mcp/tools/shell-background-panel'
import { showOwnedNotice, tabConditionOwner } from '../notifications/toast-window'
import { pluginTakenAway } from '../plugins/enabled'
import { refreshComponents } from '../sync/sync-client'
import { MissingFolder, resolveWorkingDirectory } from '../utils/working-directory'
import { ClientCommands } from './client-commands'
import { hostTools } from './host-tools'
import { mcpExecutorJournal } from './mcp-executor-journal'
import { closeResumeChoice, offerResumeChoice } from './resume-notice'
import { relayQuestions, sessionSocket } from './session-socket'

export type { ExtendedConnectionState } from '@kamin/bridge-client/host'
export type { DeletionResult, ExtendedStatus } from '@kamin/bridge-client/host'
type Skills = Parameters<typeof sessionHelpCard>[1]

/** What this host's tabs tell it, and what it supplies to them. */
export type TabHooks = LibraryTabHooks<ConnectionManager>

/** A server's hook command. An open chat, or a call under way, may still ask for one of a
 *  plugin the person has taken away: that hook is nobody's now and says nothing. */
async function runHook(msg: any, cwd: string | undefined, tabId: string): Promise<HookResult> {
  const nobodys = () => !!msg.pluginId && pluginTakenAway(msg.pluginId, cwd)
  if (nobodys()) return SAID_NOTHING
  try {
    const result = await runOwnHook(msg, cwd, tabId)
    // Its files may have gone under it. What it refused before that stays refused.
    return result.outcome === 'error' && result.exitCode !== 2 && nobodys() ? SAID_NOTHING : result
  } catch (error) {
    if (nobodys()) return SAID_NOTHING
    // A check before a call that could not run has not passed the call.
    if (error instanceof MissingFolder && msg.event === 'PreToolUse')
      return { stdout: '', stderr: `A PreToolUse hook could not run. ${error.message}`, exitCode: 2, outcome: 'error', durationMs: 0 }
    throw error
  }
}

const SAID_NOTHING: HookResult = { stdout: '', stderr: '', exitCode: 0, outcome: 'success', durationMs: 0 }

/** Run it here with the full PATH and environment. */
async function runOwnHook(msg: any, cwd: string | undefined, tabId: string): Promise<HookResult> {
  let verifiedPluginRoot: string | undefined
  if (msg.codexToolHook) {
    const { verifyCodexToolHook } = await import('../hooks/verify-codex-tool-hook')
    verifiedPluginRoot = await verifyCodexToolHook(msg, msg.codexToolHook, cwd)
    msg = { ...msg, cwd, payload: { ...msg.payload, cwd }, env: { CLAUDE_BRIDGE_HOOK: '1' } }
  }
  const { handleMonitorTriggerCommand } = await import('../plugin-monitors')
  if (await handleMonitorTriggerCommand(tabId, String(msg.command ?? ''), msg.payload ?? {}, msg.pluginId))
    return SAID_NOTHING
  if (msg.pluginId && !verifiedPluginRoot) {
    const { verifyPluginCommand } = await import('../hooks/verify-codex-tool-hook')
    verifiedPluginRoot = await verifyPluginCommand(msg, cwd)
  }
  const { executeHook } = await import('../hooks/executor')
  return (await executeHook(msg, cwd, { verifiedPluginRoot })) as HookResult
}

/** This host's side of every tab. */
export const kaminTabPorts: SessionTabPorts<WebSocket, Skills> = {
  socket: sessionSocket,
  opened: relayQuestions,
  generation: hostOrder(),
  respawned: hostGeneration() > 1,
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
  // Named also when it is not there: each tool, hook and deny rule sees the real folder.
  workingDirectory: (cwd) => (cwd?.trim() ? cwd : resolveWorkingDirectory(cwd)),
  commands: (tabId, publish, ask) => new ClientCommands(tabId, publish, ask),
  shells: {
    prewarm: () => import('../mcp/tools/shell-prewarm').then((m) => m.prewarmShellTools()),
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
