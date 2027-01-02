import type { ClientToolName } from '@kamin/bridge-contracts/client-tools'
import { readFile, writeFile, editFile, globSearch, grepSearch } from './tools/file-system'
import { bashExecute, powerShellExecute } from './tools/shell'
import { readBackgroundOutput, killBackgroundShell } from './tools/shell-background-tools'
import { notebookEdit } from './tools/notebook'
import { webFetch } from './tools/web'
import { enterWorktree, exitWorktree } from './tools/git'
import { askUserQuestion, enterPlanMode, exitPlanMode } from './tools/ui-tools'
import { pushNotification, todoWrite, todoList } from './tools/notifications'
import { showWidget } from './tools/widget'
import { previewMount, previewUpdate, previewUnmount } from './tools/preview'
import { listWorkspaceSkills } from './tools/workspace-skills'
import { toolSearch } from './tools/search-tools'
import { bridgeExtensions } from './tools/extensions'
import { manageBridgeExtension } from './tools/manage-extension'
import { lspDiagnostics, lspHover, lspDefinition, lspReferences } from './tools/lsp'

import { resolveWorkingDirectory } from '../utils/working-directory'
import type { McpResult } from './tool-result'
export type { McpResult } from './tool-result'
import type { ToolCallContext } from './tool-context'
export type { ToolCallContext as ToolContext } from './tool-context'
export type ToolHandler = (input: Record<string, unknown>, context?: ToolCallContext) => Promise<McpResult>

/** For what runs in the chat's folder: refused while that folder is not there. */
const inFolder = (run: ToolHandler): ToolHandler => async (input, context) => {
  resolveWorkingDirectory(context?.cwd)
  return run(input, context)
}

// Keep the map extensible for synthetic handlers while checking built-in
// names at compile time. The contract test also verifies completeness.
export const toolRegistry: Map<string, ToolHandler> = new Map<ClientToolName, ToolHandler>([
  // ── File system ─────────────────────────────────────
  ['Read', readFile],
  ['ListWorkspaceSkills', listWorkspaceSkills],
  ['Write', writeFile],
  ['Edit', editFile],
  ['Glob', globSearch],
  ['Grep', grepSearch],

  // ── Shell ───────────────────────────────────────────
  ['Bash', inFolder(bashExecute)],
  ['PowerShell', inFolder(powerShellExecute)],
  // Background-shell polling/termination — the run_in_background output was
  // captured but had no reader until these landed (native TaskOutput can't see
  // client-side background shells, and the bridge disables native bg tasks).
  ['BashOutput', readBackgroundOutput],
  ['KillShell', killBackgroundShell],

  // ── Notebook ────────────────────────────────────────
  ['NotebookEdit', notebookEdit],

  // ── Web ─────────────────────────────────────────────
  ['WebFetch', webFetch],

  // ── Git ─────────────────────────────────────────────
  ['EnterWorktree', inFolder(enterWorktree)],
  ['ExitWorktree', inFolder(exitWorktree)],

  // ── UI tools ────────────────────────────────────────
  ['AskUserQuestion', askUserQuestion],
  ['EnterPlanMode', enterPlanMode],
  ['ExitPlanMode', exitPlanMode],
  ['PushNotification', pushNotification],
  ['ShowWidget', showWidget],
  ['preview_mount', previewMount],
  ['preview_update', previewUpdate],
  ['preview_unmount', previewUnmount],
  ['TodoWrite', todoWrite],
  ['TodoList', todoList],

  // ── Search ──────────────────────────────────────────
  ['ToolSearch', toolSearch],

  // ── LSP (plugin-provided language servers) ──────────
  //
  // These are always registered but return an error when no plugin LSP
  // server knows the file's extension. Claude can probe with Diagnostics
  // and fall back to Grep/Read if the result is "no server for X".
  ['LspDiagnostics', lspDiagnostics],
  ['LspHover', lspHover],
  ['LspDefinition', lspDefinition],
  ['LspReferences', lspReferences],

  // ── What extends the agents ─────────────────────────
  ['BridgeExtensions', bridgeExtensions],
  ['ManageBridgeExtension', manageBridgeExtension],
])

/**
 * Get all registered tool names.
 */
export function getRegisteredTools(): string[] {
  return Array.from(toolRegistry.keys())
}
