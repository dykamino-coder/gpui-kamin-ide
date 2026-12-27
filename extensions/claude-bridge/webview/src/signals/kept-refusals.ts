// Refused messages the input could not take back (together with what it held
// they exceeded a draft). The host keeps each one whole; the composer shows a
// notice per message until it is put back or discarded (KeptRefusalNotice).
import { signal } from '@preact/signals'
import { removeTabValue } from './tab-value'

export interface KeptRefusal {
  id: string
  bytes: number
  warning: string
  /** The start of the message and its number of files; absent from an older host. */
  preview?: string | undefined
  files?: number | undefined
}
export const keptRefusals = signal(new Map<string, KeptRefusal[]>())

export function noteKept(tabId: string, item: KeptRefusal): void {
  const current = keptRefusals.peek().get(tabId) ?? []
  if (current.some((kept) => kept.id === item.id)) return
  keptRefusals.value = new Map(keptRefusals.peek()).set(tabId, [...current, item])
}

export function dropKept(tabId: string, id: string): void {
  const current = keptRefusals.peek().get(tabId)
  if (!current?.some((kept) => kept.id === id)) return
  const next = new Map(keptRefusals.peek())
  const rest = current.filter((kept) => kept.id !== id)
  if (rest.length) next.set(tabId, rest)
  else next.delete(tabId)
  keptRefusals.value = next
}

/** The tab closed: the host drops its kept messages with it. */
export function forgetKept(tabId: string): void {
  removeTabValue(keptRefusals, tabId)
}
