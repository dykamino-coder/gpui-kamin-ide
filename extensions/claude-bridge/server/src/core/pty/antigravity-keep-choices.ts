import type { AntigravityChat } from './antigravity-chat'
import { AGY_PERMISSION_MODES } from './antigravity-launch-modes'
import { readModelSelection, rememberModelSelection } from './model-selection'
import { retainModeSelection } from './permission-selections'

/** The model and the mode picked for this chat stay with its conversation. */
export function keepChoices(chat: AntigravityChat, id: string): void {
  const { session } = chat
  if (!session) return
  // The conversation's choice from its first hook on: a turn that fails before
  // any answer (a quota error) leaves no row to read the model back from.
  const picked = session.launchConfig?.model
  if (picked && readModelSelection(id)?.model !== picked) rememberModelSelection(id, picked)
  // A mode picked before agy named the conversation (a new chat, an engine
  // switch, an empty chat started afresh) is kept for its cold resume too.
  const mode = session.launchConfig?.permissionMode
  if (!mode || mode === 'default' || !AGY_PERMISSION_MODES.includes(mode)) return
  try {
    retainModeSelection(session.tokenId, session.conversation?.id ?? id, mode, [chat.launch.settingsDir, id])
  } catch (error) {
    chat.diagnostic('permission mode not kept', { error: (error as Error).message.slice(0, 120) })
  }
}
