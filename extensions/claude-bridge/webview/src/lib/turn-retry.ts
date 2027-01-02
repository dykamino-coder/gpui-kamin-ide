import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { turnRetry, type TurnRetry } from '@kamin/bridge-client/chat-view'
import { conversationRecordKind } from '@kamin/bridge-contracts/conversation-records'
import { typedCommand } from '@kamin/bridge-submissions'
import { getJsonlEntries } from '../signals/jsonl'
import { submissions } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import type { JsonlEntryData } from '../types/jsonl'
import { rememberOriginal, sendMessageToTab } from './send-message'

/** A message that the transcript does not have yet, on its way or just taken. One that
 *  waited behind the cut turn and came back unconfirmed has its own Retry and does not
 *  count, and neither does a command of the CLI: it is no turn. */
function sentSince(tabId: string, notice: JsonlEntryData): boolean {
  const cutAt = Date.parse(notice.timestamp ?? '')
  return !!submissions.value.get(tabId)?.some(item => !item.rejected && typedCommand(item.text) === undefined && (
    (!item.committed && ['queued', 'sending', 'native', 'fallback'].includes(item.state ?? '')) ||
    ((item.committed || item.state === 'uncertain') && Date.parse(item.timestamp ?? '') > cutAt)))
}

/** The user wrote after this notice (Retry included): it asks for nothing more. */
export function chatMovedOn(tabId: string | null, notice: JsonlEntryData): boolean {
  if (!tabId || !notice.uuid) return false
  const rows = getJsonlEntries(tabId)
  for (let i = rows.length - 1; i >= 0 && rows[i]!.uuid !== notice.uuid; i--)
    if (conversationRecordKind(rows[i]!) === 'human') return true
  return sentSince(tabId, notice)
}

/** The message Retry of this notice sends, while the chat has not moved on. */
export function offeredRetry(tabId: string | null, notice: JsonlEntryData): TurnRetry | null {
  if (!tabId || !notice.retry || sentSince(tabId, notice)) return null
  return turnRetry(notice, getJsonlEntries(tabId))
}

/** Sends it as the composer sends a message: a new submission with its own receipt. */
export function retryTurn(bridge: KaminBridgeApi, tabId: string, notice: JsonlEntryData): void {
  const retry = offeredRetry(tabId, notice)
  if (!retry) return
  if (retry.draft) rememberOriginal(tabId, retry.text, retry.draft)
  try {
    sendMessageToTab(bridge, tabId, retry.text)
  } catch (error) {
    showToast({ type: 'error', title: 'Not sent', message: (error as Error).message })
  }
}
