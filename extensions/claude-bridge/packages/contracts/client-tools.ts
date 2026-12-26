import { SHELL_MAX_MS } from './shell-limits.js'

/** Wire contract shared by the IDE, workspace client and session gateway.
 * Permission categories describe local approval, independent of MCP readOnlyHint. */
export interface HostDeclaration {
  /** Compares identified todos after local approval and waits for a hook decision. */
  taskCompletionProtocol?: 1
  taskCreationProtocol?: 1
  /** The hook operations this client executes (hook-operations.ts, PP-4). */
  hookOperations?: string[]
  tools: string[]
  platform: string
  place: string
  /** Client home for hook paths rooted at ~/. */
  home?: string
}

type Requirement = 'always' | 'bash' | 'powershell' | 'shell' | 'git' | 'preview'
type Route = 'replacement' | 'bridge' | 'plan' | 'skills' | 'native-search'
export type ToolCategory =
  | 'read-only'
  | 'write'
  | 'shell'
  | 'git'
  | 'network'
  | 'agent'
  | 'task'
  | 'team'
  | 'ui'
  | 'preview'
  | 'notification'
  | 'todo'
  | 'lsp'
  /** Asks the person itself, with what it is about to do, in every mode. */
  | 'extension'

export const DEFAULT_CALL_MS = 120_000
export const LONG_CALL_MS = 30 * 60_000
export const EXTERNAL_CALL_MAX_MS = 30 * 60_000

/** Every built-in declares its gateway deadline. Only human input may wait indefinitely. */
function tool(category: ToolCategory, route: Route, timeoutMs: number | null, requires: Requirement = 'always') {
  return { category, route, timeoutMs, requires }
}

export const CLIENT_TOOLS = {
  Read: tool('read-only', 'replacement', LONG_CALL_MS),
  ListWorkspaceSkills: tool('read-only', 'skills', DEFAULT_CALL_MS),
  Write: tool('write', 'replacement', LONG_CALL_MS),
  Edit: tool('write', 'replacement', LONG_CALL_MS),
  Glob: tool('read-only', 'replacement', LONG_CALL_MS),
  Grep: tool('read-only', 'replacement', LONG_CALL_MS),
  Bash: tool('shell', 'replacement', SHELL_MAX_MS, 'bash'),
  PowerShell: tool('shell', 'replacement', SHELL_MAX_MS, 'powershell'),
  BashOutput: tool('shell', 'replacement', DEFAULT_CALL_MS, 'shell'),
  KillShell: tool('shell', 'replacement', DEFAULT_CALL_MS, 'shell'),
  NotebookEdit: tool('write', 'replacement', LONG_CALL_MS),
  WebFetch: tool('network', 'replacement', LONG_CALL_MS),
  EnterWorktree: tool('git', 'replacement', LONG_CALL_MS, 'git'),
  ExitWorktree: tool('git', 'replacement', LONG_CALL_MS, 'git'),
  AskUserQuestion: tool('ui', 'replacement', null),
  ExitPlanMode: tool('ui', 'plan', null),
  EnterPlanMode: tool('ui', 'plan', null),
  PushNotification: tool('notification', 'replacement', DEFAULT_CALL_MS),
  ShowWidget: tool('ui', 'bridge', DEFAULT_CALL_MS),
  preview_mount: tool('preview', 'bridge', DEFAULT_CALL_MS, 'preview'),
  preview_update: tool('preview', 'bridge', DEFAULT_CALL_MS, 'preview'),
  preview_unmount: tool('preview', 'bridge', DEFAULT_CALL_MS, 'preview'),
  TodoWrite: tool('todo', 'replacement', DEFAULT_CALL_MS),
  TodoList: tool('todo', 'bridge', DEFAULT_CALL_MS),
  ToolSearch: tool('read-only', 'native-search', DEFAULT_CALL_MS),
  LspDiagnostics: tool('lsp', 'bridge', LONG_CALL_MS),
  LspHover: tool('lsp', 'bridge', LONG_CALL_MS),
  LspDefinition: tool('lsp', 'bridge', LONG_CALL_MS),
  LspReferences: tool('lsp', 'bridge', LONG_CALL_MS),
  BridgeExtensions: tool('read-only', 'bridge', LONG_CALL_MS),
  ManageBridgeExtension: tool('extension', 'bridge', LONG_CALL_MS),
}

export type ClientToolName = keyof typeof CLIENT_TOOLS

export function clientTool(name: string) {
  return Object.hasOwn(CLIENT_TOOLS, name) ? CLIENT_TOOLS[name as ClientToolName] : undefined
}

/** Only gateway built-ins execute against this capability list. Plan mode,
 * native search and the synchronized skill catalog have separate routing.
 * A missing list means a legacy connection, an empty list means no tools. */
export function unavailableClientTool(name: string, available?: readonly string[]): string | undefined {
  if (!available || available.includes(name)) return
  const route = clientTool(name)?.route
  if (route === 'replacement' || route === 'bridge') return 'Tool ' + name + ' is not available in this session'
}

export function isCatalogRelay(name: string): boolean {
  return name === '__bridge_mcp_resource_read' || name === '__bridge_mcp_prompt_get'
}

export function toolsForRoute(route: Route): string[] {
  return Object.keys(CLIENT_TOOLS).filter((name) => clientTool(name)?.route === route)
}
