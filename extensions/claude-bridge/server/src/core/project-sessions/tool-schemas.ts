import { READ_ONLY } from '@kamin/bridge-contracts/mcp-tools'

const ID = { type: 'string', description: 'session_id from project_sessions_list.' }
const AGENT = {
  type: 'string',
  description: 'Optional subagent/teammate id from project_session_subagents; reads that transcript instead.',
}
const KINDS_SCHEMA = {
  type: 'array',
  items: {
    type: 'string',
    enum: [
      'user',
      'assistant',
      'tool_result',
      'compact_summary',
      'compact_boundary',
      'system',
      'attachment',
      'meta',
      'other',
    ],
  },
  description:
    'Entry kinds to include. user = typed prompts; assistant = model turns (text, thinking, tool calls); tool_result = tool outputs; compact_summary/compact_boundary = compaction; system, attachment, meta (hook/command rows), other (bookkeeping rows).',
}
const SINCE = { type: 'string', description: 'Only entries at or after this ISO-8601 time.' }
const UNTIL = { type: 'string', description: 'Only entries at or before this ISO-8601 time.' }
const CURSOR = {
  type: 'string',
  description: 'next_cursor from the previous page, unchanged. Other paging arguments are ignored with it.',
}
// MCP clients and the server use exactly the same numeric contract.
const integer = (minimum: number, maximum: number) => ({ type: 'integer' as const, minimum, maximum })
export const bounds = {
  conversations: { ...integer(1, 200), default: 50 },
  agents: { ...integer(1, 500), default: 100 },
  offset: { ...integer(0, 1_000_000), default: 0 },
  index: integer(0, Number.MAX_SAFE_INTEGER),
  tail: integer(1, 1000),
  maxChars: { ...integer(1000, 200_000), default: 60_000 },
  briefChars: { ...integer(2000, 200_000), default: 40_000 },
  turns: { ...integer(1, 50), default: 10 },
  results: { ...integer(1, 200), default: 30 },
  context: { ...integer(0, 1000), default: 120 },
  sessions: 200,
  query: 1000,
}
const MAX_CHARS = { ...bounds.maxChars, description: 'Output character limit.' }
const SCOPE_NOTE = 'Read-only, same Bridge token and project folder only. Credentials redacted.'

const TOOLS = [
  {
    name: 'project_sessions_list',
    description: `List this project's chats across all engines, newest first. Returns session_id, title, active engine/model, segments after switches, dates, size, lines, subagents, live/archive source and self. Use project_session_brief to continue a neighbouring chat. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { ...bounds.conversations, description: 'Conversations per page.' },
        offset: { ...bounds.offset, description: 'next_offset from the previous page.' },
        include_archived: {
          type: 'boolean',
          description: 'Include transcripts kept only in the Bridge archive (default true).',
        },
      },
    },
  },
  {
    name: 'project_session_read',
    description: `Read a chat by JSONL index. Text includes prompts, assistant answers, summaries and short tool calls. Full adds tool data, thinking, attachments, system rows and usage. Each entry shows index, time and kind. Page metadata includes next_cursor, index range and redactions. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        session_id: ID,
        agent_id: AGENT,
        detail: { type: 'string', enum: ['text', 'full'], description: 'text (default) or full.' },
        include_tools: {
          type: 'boolean',
          description: 'Show tool arguments and tool results (default: false for text, true for full).',
        },
        include_thinking: {
          type: 'boolean',
          description: 'Show thinking blocks (default: false for text, true for full).',
        },
        kinds: KINDS_SCHEMA,
        since: SINCE,
        until: UNTIL,
        from_index: { ...bounds.index, description: 'First index (inclusive).' },
        to_index: { ...bounds.index, description: 'Stop before this index.' },
        tail: { ...bounds.tail, description: 'Last N entries.' },
        cursor: CURSOR,
        max_chars: MAX_CHARS,
      },
      required: ['session_id'],
    },
  },
  {
    name: 'project_session_raw',
    description: `Recover original JSONL except credential redactions. Join page fragments until partial_line is false. Page metadata includes next_cursor and redactions. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        session_id: ID,
        agent_id: AGENT,
        from_index: { ...bounds.index, description: 'First index (inclusive).' },
        to_index: { ...bounds.index, description: 'Stop before this index.' },
        tail: { ...bounds.tail, description: 'Last N entries.' },
        cursor: CURSOR,
        max_chars: MAX_CHARS,
      },
      required: ['session_id'],
    },
  },
  {
    name: 'project_session_search',
    description: `Search across engines for prompts, answers, thinking, tool arguments and results. Returns snippets, counts, session_id and entry index, newest chats first. For a known chat pass its ID in session_ids for a deeper literal scan. Follow next_cursor until done. Read a hit with project_session_read from_index set to that index. Rows over 16 MiB are skipped. Regex checks the first 2,097,152 UTF-16 units per entry and excludes backreferences and nested repeats. For partial results inspect oversized_rows and truncated_entries. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: bounds.query, description: 'Text or regex to find.' },
        regex: { type: 'boolean', description: 'Treat query as a regex (default false).' },
        case_sensitive: { type: 'boolean', description: 'Default false.' },
        kinds: KINDS_SCHEMA,
        since: SINCE,
        until: UNTIL,
        session_ids: {
          type: 'array',
          maxItems: bounds.sessions,
          items: { type: 'string' },
          description: 'Restrict to these conversations.',
        },
        include_subagents: {
          type: 'boolean',
          description: 'Also search subagent/teammate transcripts (default false).',
        },
        max_results: { ...bounds.results, description: 'Matching entries per page.' },
        context_chars: {
          ...bounds.context,
          description: `Snippet characters per side (0–${bounds.context.maximum}). Use project_session_read for the full entry.`,
        },
        cursor: CURSOR,
        max_chars: MAX_CHARS,
      },
      required: ['query'],
    },
  },
  {
    name: 'project_session_outline',
    description: `Locate index ranges by prompt, time and compaction. Includes summaries, entry counts, tools and errors, files, branches, models and token usage. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: { session_id: ID, agent_id: AGENT },
      required: ['session_id'],
    },
  },
  {
    name: 'project_session_subagents',
    description: `List subagents and teammates with agent_id, type, prompt, description, timestamps, size and lines. Pass agent_id to read their history. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        session_id: ID,
        limit: { ...bounds.agents, description: 'Agents per page.' },
        offset: { ...bounds.offset, description: 'next_offset from the previous page.' },
      },
      required: ['session_id'],
    },
  },
  {
    name: 'project_session_brief',
    description: `Continue a chat from a Markdown brief with its title, dates, latest compact summary, recent files and turns including prompts, final answers and tools. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        session_id: ID,
        agent_id: AGENT,
        turns: { ...bounds.turns, description: 'Recent turns to include.' },
        max_chars: { ...bounds.briefChars, description: 'Brief character limit.' },
      },
      required: ['session_id'],
    },
  },
] as const

// Every project session tool only reads (SCOPE_NOTE): the gateway marks them so.
export const PROJECT_SESSION_TOOLS = TOOLS.map((tool) => ({ ...tool, annotations: READ_ONLY }))

export type ProjectSessionToolName = (typeof PROJECT_SESSION_TOOLS)[number]['name']
