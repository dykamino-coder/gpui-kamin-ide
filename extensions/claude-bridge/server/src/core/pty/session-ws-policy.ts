// The session socket's message policy: which messages wake a sleeping chat,
// the protocol fields every session:created advertises, and the handler of
// the messages outside the socket's own switch (the client's MCP question relay).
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

export function sleepAction(type: string): 'wake' | 'warm' | 'pass' | 'ignore' | 'release' {
  switch (type) {
    case 'session:warm':
      return 'warm'
    case 'session:create':
    case 'session:resume':
    case 'session:end':
      return 'release'
    case 'session:resize':
    case 'session:interrupt':
    case 'session:submission-action':
    case 'session:conversation-id-ack':
    case 'mcp:executor-ready':
    case 'mcp:receipt':
    case 'mcp:todo-check':
    case 'mcp:permission-check':
    case 'mcp:progress':
    case 'mcp:response':
    case 'mcp:denied':
    case 'elicitation:response':
    case 'jsonl:subagent-select':
    case 'mcp:register-external-tools':
    case 'mcp:register-external-content':
    case 'session:update-base-prompt':
    case 'session:drawn':
      return 'ignore'
    case 'hook:response':
    // A relayed MCP question never wakes a chat; its handler answers it.
    case 'client-elicitation:request':
    case 'client-elicitation:cancel':
    case 'agent:set-default-engine':
    case 'codex:models':
    case 'engine:models':
    case 'session:delete-data':
      return 'pass'
    default:
      return type.startsWith('commands:') ? 'pass' : 'wake'
  }
}
