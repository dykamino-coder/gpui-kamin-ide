import { MessageDisplay } from '@kamin/bridge-client/transcript'
import { signal } from '@preact/signals'
import type { JsonlEntryData } from '../types/jsonl'

const display = new MessageDisplay()
const revision = signal(0)

export function showMessageText(tab: string, uuid: string, text: string): void {
  if (display.set(tab, uuid, text)) revision.value = revision.peek() + 1
}

export function clearMessageText(tab: string): void {
  display.clear(tab)
}

export function displayedMessage(tab: string | null | undefined, row: JsonlEntryData): JsonlEntryData {
  void revision.value
  if (!tab || row.isApiErrorMessage || row.isSidechain) return row
  return display.project(tab, row)
}
