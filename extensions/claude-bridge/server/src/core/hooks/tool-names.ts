// Hooks are written for plain Claude Code, where the file and shell tools are
// called `Write`, `Bash` and so on. In a Bridge session the same tools are
// served by the `user-tools` MCP server, and the CLI matches and reports them
// as `mcp__user-tools__Write`. This module makes a hook written for the native
// name work for the Bridge tool that replaces it.
//
// A Bridge tool has one identity, its gateway name (`LspHover`), and one
// transport name per engine: `mcp__user-tools__LspHover` (Claude),
// `mcp__bridge_more__LspHover` (Codex, by the server that serves it; before the
// split every Codex tool was `mcp__bridge__…`) and `mcp_bridge_LspHover`
// (Antigravity). A hook or permission matcher naming any of them names the
// tool, on every engine: users' configs keep working when a transport changes.

import { MCP_TOOL_NAMES, NATIVE_REPLACED_TOOL_NAMES } from '@kamin/bridge-contracts/mcp-tools'
import { AGENT_ENGINES, engineDescriptor } from '../engine/engines'
import type { HookInputPayload } from './types'

export const BRIDGE_TOOL_PREFIX = 'mcp__user-tools__'

/** Events whose matcher is compared with the tool name. */
const TOOL_EVENTS: ReadonlySet<string> = new Set([
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'PermissionRequest',
  'PermissionDenied',
])

const EXACT_LIST = /^[a-zA-Z0-9_|, -]+$/

function matchesAll(matcher: string | undefined): boolean {
  return !matcher || matcher === '*'
}

/** Claude Code's matcher rule for tool events: a matcher made only of
 *  letters, digits, `_`, `-`, spaces, `,` and `|` is a list of exact names;
 *  anything else is an unanchored JavaScript regular expression. */
export function matcherAccepts(matcher: string | undefined, toolName: string): boolean {
  if (!matcher || matchesAll(matcher)) return true
  if (EXACT_LIST.test(matcher)) {
    return matcher
      .split(/[|,]/)
      .map((name) => name.trim())
      .includes(toolName)
  }
  try {
    return new RegExp(matcher).test(toolName)
  } catch {
    return false
  }
}

/** Every name gateway tool `tool` is known by: itself, each engine's
 *  transport name and the pre-split Codex name. */
export function toolNames(tool: string): string[] {
  const names = [
    tool,
    ...AGENT_ENGINES.map((engine) => engineDescriptor(engine).mcpTool.name(tool)),
    `mcp__bridge__${tool}`,
  ]
  return [...new Set(names)]
}

/** The names an engine's call answers to: every name of a Bridge tool, only its own name for any other. */
export function callNames(rawName: string, tool: string): string[] {
  return rawName === tool ? [rawName] : toolNames(tool)
}

/** Whether a tool-event matcher names gateway tool `tool` by any of its names. */
export function matcherAcceptsTool(matcher: string | undefined, tool: string): boolean {
  return toolNames(tool).some((name) => matcherAccepts(matcher, name))
}

/** The matcher to give the CLI: the user's matcher, extended so that every
 *  Bridge tool it names — by its native name, gateway name or any engine's
 *  transport name — also matches the Claude name of that tool. A matcher that
 *  already matches the Bridge name is left alone, so no hook runs twice. */
export function matcherForCli(
  event: string,
  matcher: string | undefined,
  nativeNames: readonly string[] = NATIVE_REPLACED_TOOL_NAMES,
): string | undefined {
  if (matcher === undefined || matchesAll(matcher) || !TOOL_EVENTS.has(event)) return matcher
  const added = [...new Set([...nativeNames, ...MCP_TOOL_NAMES])]
    .filter((name) => matcherAcceptsTool(matcher, name) && !matcherAccepts(matcher, BRIDGE_TOOL_PREFIX + name))
    .map((name) => BRIDGE_TOOL_PREFIX + name)
  if (added.length === 0) return matcher
  if (EXACT_LIST.test(matcher)) return [matcher, ...added].join('|')
  return `(?:${matcher})|^(?:${added.join('|')})$`
}

/** The hook input for a hook written for native names: `tool_name` is the
 *  native name when the hook's own matcher accepts it. A hook that matches
 *  only the MCP name keeps the MCP name. */
export function payloadForHook(
  matcher: string | undefined,
  payload: HookInputPayload,
  nativeNames: readonly string[] = NATIVE_REPLACED_TOOL_NAMES,
): HookInputPayload {
  const raw = (payload as { tool_name?: unknown }).tool_name
  if (typeof raw !== 'string' || !raw.startsWith(BRIDGE_TOOL_PREFIX)) return payload
  const native = raw.slice(BRIDGE_TOOL_PREFIX.length)
  if (!nativeNames.includes(native) || !matcherAccepts(matcher, native)) return payload
  return { ...payload, tool_name: native }
}
