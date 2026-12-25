// The permission mode a resumed Claude chat is launched in.
import type { SessionConfig } from '../types/pty'
import { transcriptPathOf } from '../conversation/native-paths'
import { isClaudeMode, restoredClaudeMode, type ClaudeMode } from './permission-selections'
import { lastFieldFromJsonlTail } from './transcript-tail'

/** The person's saved pick, else the mode the chat last ran in: its transcript
 *  names one with every prompt. A mode set in the Console, or picked before a
 *  `/clear`, has no saved pick, and such a chat came back in Bypass while the
 *  chat still showed Manual. Undefined: the default launch. */
export function claudeModeForResume(
  owner: string,
  config: SessionConfig,
  requestedId: string | undefined,
  settingsDir: string,
  canonical: (id: string) => string,
): ClaudeMode | undefined {
  const id = config.conversation?.id ?? requestedId ?? config.resumeConversationId
  const saved = restoredClaudeMode(owner, id, settingsDir, canonical)
  if (saved || !config.resumeConversationId || config.extraArgs?.length) return saved
  const last = lastFieldFromJsonlTail(
    transcriptPathOf(settingsDir, config.resumeConversationId),
    'permissionMode',
    (row) => (!row.isSidechain && typeof row.permissionMode === 'string' ? row.permissionMode : null),
  )?.value
  return isClaudeMode(last) && last !== 'bypassPermissions' ? last : undefined
}
