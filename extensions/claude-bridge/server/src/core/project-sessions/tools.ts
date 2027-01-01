// Server-side MCP tools that let a CLI session read the other conversations of
// its own token and project (INC-2026-0072). Unlike MCP_TOOLS, these run inside
// the Bridge server — the transcripts live here, not on the client machine — and
// they are NOT CLI-native replacements, so they stay out of MCP_TOOLS and out of
// the --disallowedTools list derived from it.

import { ArgError } from './args'
import { listSessions, listSubagents } from './list'
import { briefSession, outlineSession } from './outline'
import { readConversation, readRaw } from './read'
import { ScopeError, type CallerContext } from './scope'
import { searchSessions } from './search'
import type { ToolOutput } from './types'
import { PROJECT_SESSION_TOOLS, type ProjectSessionToolName } from './tool-schemas'
import { errorText } from '@kamin/bridge-contracts/error-text'
export { PROJECT_SESSION_TOOLS, type ProjectSessionToolName } from './tool-schemas'

const HANDLERS: Record<
  ProjectSessionToolName,
  (ctx: CallerContext, args: Record<string, unknown>) => Promise<ToolOutput>
> = {
  project_sessions_list: listSessions,
  project_session_read: readConversation,
  project_session_raw: readRaw,
  project_session_search: searchSessions,
  project_session_outline: outlineSession,
  project_session_subagents: listSubagents,
  project_session_brief: briefSession,
}

export function projectSessionToolsEnabled(): boolean {
  return (process.env.KAMIN_PROJECT_SESSION_TOOLS ?? '').toLowerCase() !== 'off'
}

export function isProjectSessionTool(name: string): name is ProjectSessionToolName {
  return Object.prototype.hasOwnProperty.call(HANDLERS, name)
}

export type Outcome = 'ok' | 'not_found' | 'invalid' | 'error' | 'cancelled'

export interface AccessRecord {
  tool: ProjectSessionToolName
  outcome: Outcome
  conversationId?: string
  self?: boolean
  bytes: number
  entries?: number
  /** Unexpected failures only (filesystem errors): for the Bridge log, never the journal. */
  error?: string
}

export interface McpToolResult {
  content: Array<{ type: 'text'; text: string }>
  isError?: boolean
}

/** Unknown or missing argument names are errors: silently ignoring a misspelled
 *  `session_id` turned a read into a misleading "not found". */
function checkArgumentNames(name: ProjectSessionToolName, args: Record<string, unknown>): void {
  const schema = PROJECT_SESSION_TOOLS.find((tool) => tool.name === name)!.inputSchema as {
    properties: Record<string, unknown>
    required?: readonly string[]
  }
  const accepted = Object.keys(schema.properties)
  const unknown = Object.keys(args).filter((key) => !accepted.includes(key))
  if (unknown.length > 0)
    throw new ArgError(`unknown argument ${unknown.join(', ')}; ${name} accepts ${accepted.join(', ')}`)
  const missing = (schema.required ?? []).filter((key) => args[key] === undefined)
  if (missing.length > 0) throw new ArgError(`${missing.join(', ')} is required`)
}

/** Run one tool; never throws. `log` receives metadata only — no content. */
export async function runProjectSessionTool(
  name: ProjectSessionToolName,
  args: Record<string, unknown>,
  ctx: CallerContext,
  log: (record: AccessRecord) => void,
): Promise<McpToolResult> {
  const requested = typeof args?.session_id === 'string' ? args.session_id : undefined
  try {
    ctx.signal?.throwIfAborted()
    checkArgumentNames(name, args ?? {})
    const out = await HANDLERS[name](ctx, args ?? {})
    ctx.signal?.throwIfAborted()
    const content = out.blocks.map((text) => ({ type: 'text' as const, text }))
    log({
      tool: name,
      outcome: 'ok',
      conversationId: out.conversationId,
      self: out.self,
      bytes: content.reduce((n, b) => n + Buffer.byteLength(b.text), 0),
      entries: out.entries,
    })
    return { content }
  } catch (err) {
    const outcome: Outcome = ctx.signal?.aborted
      ? 'cancelled'
      : err instanceof ScopeError
        ? err.outcome
        : err instanceof ArgError
          ? 'invalid'
          : 'error'
    const message =
      outcome === 'cancelled'
        ? 'project session tool cancelled'
        : err instanceof ScopeError || err instanceof ArgError
          ? err.message
          : 'project session tool failed'
    // The requested id is logged only as a pseudonymous ref by the caller's logger.
    const record: AccessRecord = { tool: name, outcome, conversationId: requested, bytes: 0 }
    if (outcome === 'error') record.error = errorText(err)
    log(record)
    return { content: [{ type: 'text', text: `Error: ${message}` }], isError: true }
  }
}
