// The session socket's message policy: which messages wake a sleeping chat,
// the protocol fields every session:created advertises, and the handler of
// the messages outside the socket's own switch (the client's MCP question relay).
import { workspacePermission } from '@kamin/bridge-contracts/permission-policy'
import type { SleepingChat } from './session-wake'
export { handleClientWsMessage, SESSION_PROTOCOLS } from './client-elicitation'

/** Messages from the user that need the CLI: their wake goes to the front of
 *  the pool. Everything else that wakes a chat (a transcript request when a tab
 *  is shown, say) waits behind them like a warm-up. */
export const URGENT_WAKE = new Set([
  'session:submitText',
  'session:input',
  'session:change-effort',
  'session:codex-collaboration',
  'session:workspace-permission',
  'session:change-model',
  'session:switch-engine',
])

/** Hibernation as the client sees it, on the ordinary activity frame: an
 *  asleep chat is idle at its prompt (typing into it sends `session:warm`),
 *  a waking one shows a working status until its new CLI reports itself. */
export const hibernationFrame = (sessionId: string, hibernation: 'asleep' | 'waking' | 'awake') => ({
  type: 'session:activity' as const,
  sessionId,
  hookDriven: true,
  rawTitle: hibernation === 'waking' ? 'Waking up the session…' : '',
  isWorking: hibernation === 'waking',
  waiting: false,
  ...(hibernation === 'asleep' ? { promptReady: true } : {}),
  hibernation,
})

type SleepAction = 'wake' | 'warm' | 'pass' | 'ignore' | 'release'
const sleepActions: Readonly<Record<string, SleepAction>> = {
  'session:warm': 'warm',
  'session:create': 'release',
  'session:resume': 'release',
  'session:end': 'release',
  'session:resize': 'ignore',
  'session:interrupt': 'ignore',
  'session:submission-action': 'ignore',
  'session:conversation-id-ack': 'ignore',
  'mcp:executor-ready': 'ignore',
  'mcp:receipt': 'ignore',
  'mcp:todo-check': 'ignore',
  'mcp:permission-check': 'ignore',
  'mcp:progress': 'ignore',
  // The bytes of an attachment the next engine is given with the chat.
  'mcp:response': 'pass',
  'mcp:denied': 'pass',
  'elicitation:response': 'ignore',
  'jsonl:subagent-select': 'ignore',
  'mcp:register-external-tools': 'ignore',
  'mcp:register-external-content': 'ignore',
  'session:update-base-prompt': 'ignore',
  'session:drawn': 'ignore',
  // Nothing runs, so there is no console: the page says when it starts.
  'session:console-request': 'ignore',
  'session:console-visible': 'ignore',
  // The chat moves from its files, without its engine.
  'session:switch-engine': 'pass',
  'client-elicitation:request': 'pass',
  'client-elicitation:cancel': 'pass',
  'hook:response': 'pass',
  'agent:set-default-engine': 'pass',
  'codex:models': 'pass',
  'engine:models': 'pass',
  'session:delete-data': 'pass',
  // Read from the file (transcript-reader.ts), without an engine.
  'history:read': 'pass',
  'jsonl:segment-request': 'pass',
  'jsonl:download-request': 'pass',
}
export function sleepAction(type: string): SleepAction {
  return Object.hasOwn(sleepActions, type) ? sleepActions[type]! : type.startsWith('commands:') ? 'pass' : 'wake'
}

/** What a message does to this sleeping chat. The client repeats its permission
 *  mode after every session:created: only a different one is the user's act. While
 *  a wake runs every mode counts, or a change back would be lost. */
export function actionInSleep(msg: { type: string; mode?: unknown }, chat: SleepingChat, waking: boolean): SleepAction {
  if (msg.type === 'session:workspace-permission' && !waking) {
    const mode = workspacePermission(msg.mode)
    if (mode && mode === chat.launchConfig?.workspacePermission) return 'ignore'
  }
  return sleepAction(msg.type)
}
