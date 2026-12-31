// The session socket's reader of client frames (/ws/session): one table for
// every declared client frame. A field the server reads must have its declared
// kind when it is present; a frame that breaks that is refused by type and
// field, never by value (frames carry conversation text). Absent fields, fields
// the table does not name and frame types it does not know pass as sent, so an
// older client (fewer fields) and a newer one (more fields, new frames) still
// reach their handlers. Submissions and the question relay keep their own
// contracts; their rows only name the envelope.
import type { ClientMessage } from './client-frames'

type Kind = 'string' | 'number' | 'boolean' | 'object' | 'array' | 'present'
type Fields = Readonly<Record<string, Kind>>

/** Every declared client frame, with the kinds of the fields its handler reads.
 *  A new frame type does not compile until it has a row here. */
const CLIENT_FRAME_FIELDS: { readonly [T in ClientMessage['type']]: Fields } = {
  'commands:list': {},
  'commands:clear': {},
  'commands:stop': { id: 'string' },
  'commands:output': { id: 'string' },
  'commands:report': { report: 'object' },
  'mcp:register-external-tools': { tools: 'array', servers: 'array' },
  'mcp:register-external-content': { resources: 'array', resourceTemplates: 'array', prompts: 'array' },
  'jsonl:download-request': { agentId: 'string', transferId: 'string' },
  'jsonl:sync-request': {},
  'jsonl:segment-request': { fromTs: 'string', toTs: 'string' },
  'jsonl:subagent-select': { agentId: 'string' },
  'hook:response': { requestId: 'string', result: 'object' },
  'agent:set-default-engine': { engine: 'string' },
  'codex:models': { token: 'string' },
  'engine:models': { engine: 'string', token: 'string', preferences: 'boolean' },
  'session:create': {
    token: 'string',
    cwd: 'string',
    cols: 'number',
    rows: 'number',
    history: 'object',
    host: 'object',
  },
  'session:resume': {
    token: 'string',
    conversationId: 'string',
    cwd: 'string',
    cols: 'number',
    rows: 'number',
    history: 'object',
    host: 'object',
    attachOnly: 'boolean',
    startAsleep: 'boolean',
    taskOwner: 'string',
  },
  'history:read': { token: 'string', conversationId: 'string', history: 'object' },
  'session:end': { handoff: 'boolean', leaving: 'boolean' },
  'session:input': { data: 'string' },
  'session:interrupt': {},
  'session:resize': { cols: 'number', rows: 'number' },
  'session:drawn': { total: 'number' },
  'session:console-request': {},
  'session:console-visible': { sessionId: 'string', visible: 'boolean' },
  'session:config-ready': { attachId: 'string', hookSyncFailed: 'boolean' },
  'session:change-effort': { effort: 'string' },
  'session:change-model': { model: 'string' },
  'session:switch-engine': { engine: 'string', model: 'string', requestId: 'string' },
  'session:submitText': {},
  'session:submission-action': {},
  'mcp:response': { requestId: 'string', result: 'present' },
  'mcp:denied': { requestId: 'string', reason: 'string' },
  'elicitation:response': { requestId: 'string', action: 'string', content: 'object' },
  'client-elicitation:request': {},
  'client-elicitation:cancel': {},
  'session:ping': {},
  'session:warm': {},
  'session:conversation-id-ack': { sessionId: 'string', conversationId: 'string', revision: 'number' },
  'session:change-claude-permission-mode': { sessionId: 'string', mode: 'string' },
  'session:codex-collaboration': { sessionId: 'string', mode: 'string' },
  'session:workspace-permission': { sessionId: 'string', mode: 'string' },
  'session:update-base-prompt': { basePrompt: 'string' },
  'session:delete-data': { conversationId: 'string' },
  'mcp:permission-check': { requestId: 'string' },
  'mcp:todo-check': { requestId: 'string', ids: 'array', createdIds: 'array' },
  'mcp:progress': { requestId: 'string', step: 'number' },
  'mcp:executor-ready': { executorId: 'string' },
  'mcp:receipt': {
    sessionId: 'string',
    requestId: 'string',
    taskOwner: 'string',
    executorId: 'string',
    state: 'string',
  },
}

type ClientFrameRead =
  | { ok: true; frame: { type: string; [field: string]: unknown }; known: boolean }
  | { ok: false; type?: string; field: string }

function fits(kind: Kind, value: unknown): boolean {
  switch (kind) {
    case 'string':
      return typeof value === 'string'
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
    case 'boolean':
      return typeof value === 'boolean'
    case 'array':
      return Array.isArray(value)
    case 'object':
      return !!value && typeof value === 'object' && !Array.isArray(value)
    case 'present':
      return true
  }
}

/** Check one parsed client frame. `field` is `type` for a value that is not a
 *  message; `known` is false for a frame type this contract does not declare. */
export function readClientMessage(value: unknown): ClientFrameRead {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, field: '' }
  const frame = value as { type?: unknown; [field: string]: unknown }
  if (typeof frame.type !== 'string') return { ok: false, field: 'type' }
  const type = frame.type
  const fields = Object.hasOwn(CLIENT_FRAME_FIELDS, type)
    ? CLIENT_FRAME_FIELDS[type as ClientMessage['type']]
    : undefined
  for (const [field, kind] of Object.entries(fields ?? {}))
    if (frame[field] !== undefined && !fits(kind, frame[field])) return { ok: false, type, field }
  return { ok: true, frame: frame as { type: string; [field: string]: unknown }, known: !!fields }
}
