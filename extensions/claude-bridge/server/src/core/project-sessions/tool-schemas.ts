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
const MAX_CHARS = { type: 'number', description: 'Output cap per call in characters (default 60000, max 200000).' }
const SCOPE_NOTE = 'Read-only, same Bridge token and project folder only. Credentials redacted.'

const TOOLS = [
  {
    name: 'project_sessions_list',
    description: `List this project's chats across all engines, newest first. Returns session_id, title, active engine/model, segments after switches, dates, size, lines, subagents, live/archive source and self. Use project_session_brief to continue a neighbouring chat. ${SCOPE_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Conversations per page (default 50, max 200).' },
        offset: { type: 'number', description: 'next_offset from the previous page.' },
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
        from_index: { type: 'number', description: 'Start at this entry index (inclusive).' },
        to_index: { type: 'number', description: 'Stop before this entry index (exclusive).' },
        tail: { type: 'number', description: 'Return only the last N matching entries (1..1000).' },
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
        from_index: { type: 'number', description: 'First line index (inclusive).' },
        to_index: { type: 'number', description: 'Stop before this line index (exclusive).' },
        tail: { type: 'number', description: 'Only the last N lines (1..1000).' },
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
        query: { type: 'string', description: 'Text or regex to find.' },
        regex: { type: 'boolean', description: 'Treat query as a regex (default false).' },
        case_sensitive: { type: 'boolean', description: 'Default false.' },
        kinds: KINDS_SCHEMA,
        since: SINCE,
        until: UNTIL,
        session_ids: { type: 'array', items: { type: 'string' }, description: 'Restrict to these conversations.' },
        include_subagents: {
          type: 'boolean',
          description: 'Also search subagent/teammate transcripts (default false).',
        },
        max_results: { type: 'number', description: 'Matching entries per page (default 30, max 200).' },
        context_chars: { type: 'number', description: 'Snippet context on each side (default 120).' },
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
        limit: { type: 'number', description: 'Agents per page (default 100, max 500).' },
        offset: { type: 'number', description: 'next_offset from the previous page.' },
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
        turns: { type: 'number', description: 'Recent turns to include (default 10, max 50).' },
        max_chars: { type: 'number', description: 'Brief size cap (default 40000, max 200000).' },
      },
      required: ['session_id'],
    },
  },
] as const

// Every project session tool only reads (SCOPE_NOTE): the gateway marks them so.
export const PROJECT_SESSION_TOOLS = TOOLS.map((tool) => ({ ...tool, annotations: READ_ONLY }))

export type ProjectSessionToolName = (typeof PROJECT_SESSION_TOOLS)[number]['name']
