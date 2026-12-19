// The client's report of how far each of its MCP servers got in starting
// (PP-3; client host start-report.ts), carried with the tool registration.
// A server that stopped short becomes one chat notice per new failure, so the
// user and the model read "this server did not start, and why" instead of a
// tool that is simply missing. The last report is kept for the compatibility
// view.
import type { McpServerStart } from '@kamin/bridge-contracts/types'
import { flushHookNotices, queueConfigurationNotice } from '../hooks/hook-notices'
import type { PtySession } from '../types/pty'
import { refusedExternalTools } from './mcp-session-catalog'
import { CONTEXT_TAG } from '../engine/handoff'
import { eventBus } from '../events/bus'

const STAGES = new Set(['spawn', 'initialize', 'tools', 'ready'])
const STAGE_TEXT: Record<McpServerStart['stage'], string> = {
  spawn: 'could not start its process',
  initialize: 'started but did not complete the MCP handshake',
  tools: 'connected but did not list its tools',
  ready: 'connected but is not available',
}
const reports = new WeakMap<PtySession, McpServerStart[]>()
// The model's line: each new note once, in the next user turn's hidden context. By session id, so a
// note found before the session object exists (its hooks are selected at launch) reaches it too.
const noted = new Map<string, Set<string>>()
const pendingLines = new Map<string, string[]>()
eventBus.on('session:destroyed', (event) => {
  const id = (event.data as { sessionId: string }).sessionId
  noted.delete(id)
  pendingLines.delete(id)
})

/** Tell the model once that something it may look for is not available in this chat (PP-3, PP-4). */
export function noteForModel(sessionId: string, line: string): void {
  const seen = noted.get(sessionId) ?? new Set<string>()
  noted.set(sessionId, seen)
  if (seen.has(line)) return
  seen.add(line)
  pendingLines.set(sessionId, [...(pendingLines.get(sessionId) ?? []), line])
}

/** The unavailable MCP servers and tools the model has not been told about yet; taken once delivered. */
export function peekServerStartNote(
  session: PtySession,
  userText: string,
): { text: string; accepted: () => void } | null {
  const lines = pendingLines.get(session.id)
  if (!lines?.length || userText.trimStart().startsWith('/')) return null
  const text = [`<${CONTEXT_TAG}>`, ...lines, `</${CONTEXT_TAG}>`].join('\n')
  return {
    text,
    accepted: () => pendingLines.set(session.id, (pendingLines.get(session.id) ?? []).slice(lines.length)),
  }
}

const text = (value: unknown, max: number): string | undefined =>
  typeof value === 'string' && value ? value.slice(0, max) : undefined

/** Client input: only well-formed entries count, with bounded text. */
function read(reported: unknown): McpServerStart[] {
  if (!Array.isArray(reported)) return []
  return reported.slice(0, 256).flatMap((entry): McpServerStart[] => {
    const id = text(entry?.id, 200)
    const name = text(entry?.name, 200)
    if (!id || !name || !STAGES.has(entry.stage) || typeof entry.ok !== 'boolean') return []
    const pluginId = text(entry.pluginId, 200)
    const reason = text(entry.reason, 300)
    const tools = Number.isSafeInteger(entry.tools) && entry.tools >= 0 ? entry.tools : 0
    return [
      {
        id,
        name,
        ...(pluginId ? { pluginId } : {}),
        stage: entry.stage,
        ok: entry.ok,
        ...(reason ? { reason } : {}),
        tools,
      },
    ]
  })
}

/** The servers of the client's last report; undefined for a client that does not report them. */
export function serverStarts(session: PtySession): readonly McpServerStart[] | undefined {
  return reports.get(session)
}

export function noteServerStarts(
  session: PtySession,
  reported: unknown,
  tools: readonly { name: string }[] = [],
): void {
  // Registration: a tool the gateway refuses to offer is named, never silently missing.
  const refused = refusedExternalTools(tools)
  for (const { name, reason } of refused) {
    queueConfigurationNotice(session, `MCP tool ${name}`, `is not offered in this chat: ${reason}`)
    noteForModel(session.id, `Bridge note: the MCP tool ${name} is not available in this chat (${reason}).`)
  }
  let failed = refused.length > 0
  if (reported === undefined) {
    if (failed) flushHookNotices(session)
    return
  }
  const starts = read(reported)
  reports.set(session, starts)
  for (const start of starts) {
    const source = `MCP server ${start.name}${start.pluginId ? ` (plugin ${start.pluginId})` : ''}`
    // Connected and working, yet nothing to call: said once, so a missing tool is never silent.
    const empty = start.ok && start.stage === 'ready' && start.tools === 0
    if (empty) {
      failed = true
      queueConfigurationNotice(session, source, 'connected but offers no tools')
      noteForModel(session.id, `Bridge note: ${source} is connected but offers no tools.`)
    }
    if (start.ok) continue
    failed = true
    const reason = `${STAGE_TEXT[start.stage]}${start.reason ? `: ${start.reason}` : ''}. Its tools are not available in this chat`
    queueConfigurationNotice(session, source, reason)
    noteForModel(session.id, `Bridge note: ${source} ${reason}; do not look for them.`)
  }
  if (failed) flushHookNotices(session)
}
