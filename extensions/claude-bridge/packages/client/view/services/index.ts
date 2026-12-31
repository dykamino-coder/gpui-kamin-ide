//! Представление службы отдельно от классификации для передачи истории и учёта сообщений.
import { conversationContent, conversationRecordKind, isAssistantNotice } from '../../session/conversation-records.js'
import { userText } from '../../session/transcript-roles.js'
import { parseHookWake, parseTaskNotification } from '../../session/task-notification.js'
import { isVisibleAttachment } from '../row-kinds.js'
import type { ChatRow } from '../chat-row.js'
import { contextDelivery } from './antigravity.js'
import { appContext, appEnvelope, appFailure, appNotice } from './codex.js'
import { attachmentNotice, contextOnly, mailboxNotice } from './claude.js'
import { plainNotice, tokenNotice, words } from './plain.js'
import { reloadNotice } from '../cli-command-merge.js'
import { stoppedCallNotice } from '../unfinished-calls.js'
import { hookWarning } from './hook-warning.js'

export { plainNotice }

function textOf(row: ChatRow) {
  return userText(conversationContent(row)).trim()
}

export function delivery(row: ChatRow) {
  if (row.type !== 'user' && row.type !== 'attachment' && row.type !== 'system') return
  return contextDelivery(textOf(row), !!(row.isMeta || row.attachment?.isMeta || row.type === 'system'))
}

export function feedKind(row: ChatRow) {
  if (isAssistantNotice(row) && !row.isApiErrorMessage && !row.isAbortedMidStream && !row.message?.stop_reason) return 'system'
  if (row.type !== 'user' && row.type !== 'attachment') return conversationRecordKind(row)
  const text = textOf(row)
  if (row.submissionId && !row.isMeta && text) return 'human'
  if (appEnvelope(text)) return 'system'
  const note = contextDelivery(text, !!(row.isMeta || row.attachment?.isMeta))
  if (note) return note.peer ? 'teammate' : 'system'
  return conversationRecordKind(row)
}

export function hiddenContext(row: ChatRow): boolean {
  if (row.type !== 'user' && row.type !== 'attachment') return false
  if (row.isCompactSummary) return false
  const text = textOf(row)
  if (row.attachment?.type === 'queued_command' && !isVisibleAttachment(row)) return true
  if (row.isMeta && appContext(text)) return true
  if (contextOnly(row.attachment?.type, text, row.attachment)) return conversationRecordKind(row) === 'system'
  return !!contextDelivery(text, !!(row.isMeta || row.attachment?.isMeta))?.hidden
}

export function taskState(row: ChatRow) {
  if (row.type === 'system' && row.subtype === 'task_notification') {
    const status = (row as { status?: unknown }).status
    if (typeof status === 'string') return status
  }
  return parseTaskNotification(textOf(row))?.status
}

export function serviceFailure(row: ChatRow) {
  return (row.type === 'user' && appFailure(textOf(row))) || row.level === 'error' || row.subtype === 'api_error' || row.subtype === 'init' ||
    row.subtype === 'hook_summary' || /^(?:hook_(?:non_)?blocking_error|hook_error)$/.test(row.attachment?.type ?? '') ||
    (row.subtype === 'task_notification' && taskState(row) === 'failed')
}

/** Self-contained status lines need no second copy in an expanded fold. */
export function singleLineNotice(row: ChatRow): string | undefined {
  if (row.type !== 'system' || row.level === 'error' || row.level === 'warning' || typeof row.content !== 'string') return
  return reloadNotice(row.content, row.subtype === 'local_command') ?? tokenNotice(row.content.trim())
}

export function serviceLabel(row: ChatRow): string {
  const line = singleLineNotice(row)
  if (line) return line
  const text = textOf(row)
  if (row.type === 'system' || row.isMeta || row.attachment?.isMeta) {
    const stopped = stoppedCallNotice(text)
    if (stopped) return stopped
  }
  if (row.type === 'system' && row.level === 'warning') {
    const warning = hookWarning(text)
    if (warning) return warning
  }
  const note = delivery(row)
  if (note?.label) return note.label
  if (row.isCompactSummary) return 'Earlier messages were summarized'
  if (text.startsWith('[Bridge history boundary:')) return 'Some earlier messages were left out of the model’s context'
  if (row.subtype === 'task_notification' || feedKind(row) === 'task') {
    const task = parseTaskNotification(text)
    const status = taskState(row)
    if (status) return plainNotice(task?.tool, 'Task') + ' ' + (words(status).toLowerCase() || 'updated')
    return plainNotice(parseHookWake(text)?.summary, 'Task update')
  }
  if (feedKind(row) === 'teammate') return 'Message from a teammate'
  switch (row.subtype) {
    case 'api_error': {
      const retry = row.retryInMs != null || row.retryAttempt != null
      const count = row.retryAttempt && row.maxRetries ? ' (' + row.retryAttempt + ' of ' + row.maxRetries + ')' : ''
      return retry ? 'Request failed. Retrying' + count : 'Request failed'
    }
    case 'init': return 'Some MCP servers failed to start'
    case 'history_boundary': return 'Some earlier messages were left out of the model’s context'
    case 'permissions_reset': return plainNotice(text, 'Chat permissions were reset')
    case 'hook_summary': return 'Some hooks or settings could not be applied'
    case 'model_fallback': return plainNotice(text, 'Switched to a fallback model')
    case 'away_summary': return 'Activity while you were away'
  }
  const type = row.attachment?.type
  const name = words(type ?? row.subtype ?? '') || 'System update'
  if (type && type !== 'queued_command') return attachmentNotice(type, row.attachment?.filename, row.attachment?.decision) ?? plainNotice(row.attachment, name)
  return appNotice(text, row.subtype) ?? mailboxNotice(text) ?? plainNotice(text || row.content, name)
}
