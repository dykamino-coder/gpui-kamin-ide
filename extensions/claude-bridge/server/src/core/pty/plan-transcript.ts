// Claude's transcript records a plan or permission decision wherever it was
// made (the chat card or the CLI's own dialog in the Console) and every
// permission mode the CLI runs in. Bridge's hooks see neither when the person
// answers in the Console: the hook asking keeps waiting and the chat kept a
// card nobody could answer any more (plan: live 1.0.170 candidate; a tool's
// permission: live 10.12).
import type { PtySession } from '../types/pty'
import { endNativePlanApproval, PLAN_APPROVAL_TOOL } from './claude-plan-approval'
import { observeClaudePermission } from './claude-permissions'
import { endNativePermissions } from './claude-tool-permission'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

type Block = { type?: unknown; id?: unknown; name?: unknown; input?: unknown; tool_use_id?: unknown }
type Entry = { type?: unknown; permissionMode?: unknown; sessionId?: unknown; message?: { content?: unknown } }

const asked = new WeakMap<PtySession, Set<string>>()
/** Tool calls without a result yet, by id: a permission card may wait on one. */
const open = new WeakMap<PtySession, Map<string, { name: string; input: unknown }>>()
const OPEN_CALLS_MAX = 256

/** Live transcript records of the chat's own CLI (not a replay of history). */
export function notePlanTranscript(session: PtySession, entries: readonly unknown[]): void {
  for (const raw of entries) {
    const entry = raw as Entry | null
    if (entry?.type === 'permission-mode') {
      if (typeof entry.permissionMode === 'string' && typeof entry.sessionId === 'string')
        observeClaudePermission(session, {
          hook_event_name: 'PermissionMode',
          session_id: entry.sessionId,
          permission_mode: entry.permissionMode,
        })
      continue
    }
    const blocks = Array.isArray(entry?.message?.content) ? (entry.message.content as Block[]) : []
    for (const block of blocks) {
      if (entry?.type === 'assistant' && block?.type === 'tool_use' && typeof block.name === 'string') {
        const calls = open.get(session) ?? new Map<string, { name: string; input: unknown }>()
        keepLatest(calls, String(block.id), { name: block.name, input: block.input }, OPEN_CALLS_MAX)
        open.set(session, calls)
      }
      if (entry?.type === 'user' && block?.type === 'tool_result') {
        const call = open.get(session)?.get(String(block.tool_use_id))
        open.get(session)?.delete(String(block.tool_use_id))
        if (call) endNativePermissions(session, call)
      }
      if (entry?.type === 'assistant' && block?.type === 'tool_use' && block.name === PLAN_APPROVAL_TOOL) {
        const ids = asked.get(session) ?? new Set<string>()
        ids.add(String(block.id))
        asked.set(session, ids)
      }
      if (
        entry?.type === 'user' &&
        block?.type === 'tool_result' &&
        asked.get(session)?.delete(String(block.tool_use_id))
      )
        endNativePlanApproval(session)
    }
  }
}
