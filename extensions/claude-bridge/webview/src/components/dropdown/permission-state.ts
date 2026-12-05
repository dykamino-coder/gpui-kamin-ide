import type { TabInfo } from '../../../shared/types'
import { jsonlEntriesByTab } from '../../signals/jsonl'
import { engineInfo } from '../../signals/agent'
import { DEFAULT_WORKSPACE_PERMISSION, PERMISSION_OPTIONS, effectivePermission } from '../../../../server/src/shared/permission-policy'

export const permissionOptions = [...PERMISSION_OPTIONS, {
  value: 'auto', icon: 'fa-wand-magic-sparkles', name: 'Auto', description: 'Automatic permissions selected in the native Console.',
}] as const

/** History belongs to the current engine and conversation, never a switched chat. */
function lastReportedMode(tabId: string, engine: string, conversation?: string): string | undefined {
  const entries = jsonlEntriesByTab.value.get(tabId)
  if (!entries || !conversation) return
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i] as { type?: string; mode?: string; permissionMode?: string; engine?: string; sessionId?: string; isSidechain?: boolean } | undefined
    if (!row || (row.engine !== undefined && row.engine !== engine) || row.isSidechain || row.sessionId !== conversation) continue
    const mode = row.permissionMode ?? (row.type === 'permission-mode' || row.type === 'mode' ? row.mode : undefined)
    if (mode) return mode
  }
}


/** Both selectors describe the same applied engine + Bridge state. */
export function effectiveTabPermission(tab: TabInfo | undefined) {
  const info = engineInfo(tab?.engine)
  const native = info.modes === 'session' ? tab?.claudePermissions?.selected ??
    (tab ? lastReportedMode(tab.id, info.id, tab.conversationId) : undefined) : undefined
  return effectivePermission(tab?.workspacePermission ?? DEFAULT_WORKSPACE_PERMISSION, native, !!info.workspacePermissionsFollowMode)
}
