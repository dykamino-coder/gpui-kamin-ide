import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'
import { turnRetry, type TurnRetry } from '@kamin/bridge-contracts/turn-retry'
import { jsonlEntriesByTab } from '../signals/jsonl'
import { submissions } from '../signals/submissions'
import { showToast } from '../signals/toasts'
import type { JsonlEntryData } from '../types/jsonl'
import { rememberOriginal, sendMessageToTab } from './send-message'

/** The message Retry of this notice sends, while the chat has not moved on: a
 *  message on its way is not in the transcript yet. One that waited behind the
 *  cut turn and came back unconfirmed has its own Retry and does not count. */
export function offeredRetry(tabId: string | null, notice: JsonlEntryData): TurnRetry | null {
  if (!tabId || !notice.retry) return null
  const cutAt = Date.parse(notice.timestamp ?? '')
  const movedOn = submissions.value.get(tabId)?.some(item => !item.committed && (
    ['queued', 'sending', 'native', 'fallback'].includes(item.state ?? '') ||
    (item.state === 'uncertain' && Date.parse(item.timestamp ?? '') > cutAt)))
  return movedOn ? null : turnRetry(notice, jsonlEntriesByTab.value.get(tabId) ?? [])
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
