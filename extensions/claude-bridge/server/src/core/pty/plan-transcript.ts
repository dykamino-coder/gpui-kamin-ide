// Claude's transcript records a plan decision wherever it was made (the chat
// card or the CLI's own dialog in the Console) and every permission mode the
// CLI runs in. Bridge's hooks see neither when the person answers in the
// Console: the hook asking for the plan keeps waiting and the chat kept a plan
// card nobody could answer any more, under a footer still saying Plan (live,
// 1.0.170 candidate).
import type { PtySession } from './types'
import { endNativePlanApproval, PLAN_APPROVAL_TOOL } from './claude-plan-approval'
import { observeClaudePermission } from './claude-permissions'

type Block = { type?: unknown; id?: unknown; name?: unknown; tool_use_id?: unknown }
type Entry = { type?: unknown; permissionMode?: unknown; sessionId?: unknown; message?: { content?: unknown } }

const asked = new WeakMap<PtySession, Set<string>>()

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
