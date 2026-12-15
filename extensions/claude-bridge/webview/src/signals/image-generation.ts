import { signal } from '@preact/signals'

export const generatingImages = signal<ReadonlySet<string>>(new Set())

export function setGeneratingImage(tabId: string, active: boolean): void {
  const current = generatingImages.peek()
  if (current.has(tabId) === active) return
  const next = new Set(current)
  if (active) next.add(tabId)
  else next.delete(tabId)
  generatingImages.value = next
}
