import { readFile, writeFile, editFile, globSearch, grepSearch } from './tools/file-system'
import { bashExecute, powerShellExecute, readBackgroundOutput, killBackgroundShell } from './tools/shell'
import { notebookEdit } from './tools/notebook'
import { webFetch } from './tools/web'
import { enterWorktree, exitWorktree } from './tools/git'
import { askUserQuestion, enterPlanMode, exitPlanMode } from './tools/ui-tools'
import { pushNotification, todoWrite, todoList } from './tools/notifications'
import { showWidget } from './tools/widget'
import { previewMount, previewUpdate, previewUnmount } from './tools/preview'
import { listWorkspaceSkills } from './tools/workspace-skills'
import { toolSearch } from './tools/search-tools'
import { lspDiagnostics, lspHover, lspDefinition, lspReferences } from './tools/lsp'

import type { McpResult } from './tool-result'
export type { McpResult } from './tool-result'
export interface ToolContext { tabId?: string | null; signal?: AbortSignal }
export type ToolHandler = (input: Record<string, unknown>, context?: ToolContext) => Promise<McpResult>

/**
 * Map of tool name to handler function.
 * Each handler receives input parameters and returns MCP-formatted result.
 *
 * Only tools that match CLI's built-in tool names are registered here.
 * LS, NotebookRead, MultiEdit — NOT real CLI tools, removed.
 */
export const toolRegistry: Map<string, ToolHandler> = new Map<string, ToolHandler>([
  // ── File system ─────────────────────────────────────
  ['Read', readFile],
  ['ListWorkspaceSkills', listWorkspaceSkills],
  ['Write', writeFile],
  ['Edit', editFile],
  ['Glob', globSearch],
  ['Grep', grepSearch],

  // ── Shell ───────────────────────────────────────────
  ['Bash', bashExecute],
  ['PowerShell', powerShellExecute],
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
  ['EnterWorktree', enterWorktree],
  ['ExitWorktree', exitWorktree],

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
])

/**
 * Get all registered tool names.
 */
export function getRegisteredTools(): string[] {
  return Array.from(toolRegistry.keys())
}

/**
 * Check if a tool is registered.
 */
export function hasToolHandler(toolName: string): boolean {
  return toolRegistry.has(toolName)
}

/**
 * Get the handler for a tool.
 */
export function getToolHandler(toolName: string): ToolHandler | undefined {
  return toolRegistry.get(toolName)
}
