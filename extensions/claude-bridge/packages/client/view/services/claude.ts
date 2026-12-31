//! Вложения контекста и доставка почты CLI. Неизвестные вложения остаются доступны.
import { plainNotice } from './plain.js'

const context = new Set((
  'instructions session_context date credential_org prompt_snapshot prompt_render_point hook_success environment model ' +
  'deferred_tools_delta agent_listing_delta mcp_instructions_delta skill_listing deferred_tools_record silent_turn_reminder ' +
  'task_reminder todo todo_reminder hook_additional_context message_pdf_reads widget_context_hint ' +
  'file_unchanged linked_plugin_tools_note plugin_note tool_offer_record ' +
  'memory_listing memory_context mcp_instructions tool_listing_delta nested_memory relevant_memories ' +
  // The count the model is told after every call (the person reads the context gauge),
  // and the CLI's own report on a request that left out an earlier thought.
  'total_tokens_reminder thinking_drop'
).split(' '))

export function contextOnly(type: string | undefined, text: string, attachment?: Record<string, unknown>) {
  if (type === 'claude_app_notice') return !attachment?.message && !attachment?.text
  if (type && context.has(type)) return true
  // Written when a hook lets the call go on, also to the card that asks the person:
  // it is not the answer. What was allowed shows by its own result.
  if (type === 'hook_permission_decision' && attachment?.decision === 'allow') return true
  return /^(?:Base directory for this skill:|<(?:tick|local-command-caveat|system-reminder|environment[_-]details|claude-mem-context|claude_background_info|fast_mode_info|env)(?=[\s>]))/.test(text)
    && !/<(?:local-command-std|command-name|task-notification|bash-input)/.test(text)
}

export function attachmentNotice(type: string, filename?: string, decision?: unknown) {
  switch (type) {
    case 'edited_text_file': return plainNotice(typeof filename === 'string' && filename.split(/[\\/]/).pop(), 'A file') + ' changed outside the chat'
    case 'hook_blocking_error': return 'A hook blocked the action'
    case 'hook_non_blocking_error': return 'A hook failed'
    case 'hook_permission_decision': return decision === 'deny' ? 'Action denied' : 'Permission request answered'
    case 'output_limit_note': return 'The reply reached its output limit'
    case 'tool_results_cut': return 'Tool output was shortened'
    case 'agent_ask_notice': return 'An agent has a question'
    case 'hook_cancelled': return 'A hook was cancelled'
  }
}

export function mailboxNotice(text: string) {
  const tag = /<(wake|relay|channel|thread|system-note|plugin-monitor-notification|mcp-resource-update|mcp-polling-update)\b[^>]*>([\s\S]*?)<\/\1>/.exec(text)
  if (!tag) return
  const labels: Record<string, string> = {
    wake: 'A hook woke the chat', relay: 'Message relayed', channel: 'Channel message', thread: 'Thread updated',
    'system-note': 'System update', 'plugin-monitor-notification': 'Plugin monitor update',
    'mcp-resource-update': 'A connected resource changed', 'mcp-polling-update': 'A connected tool reported an update',
  }
  return plainNotice(tag[2], labels[tag[1]!])
}
