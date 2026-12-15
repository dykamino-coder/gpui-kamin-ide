import type { Signal } from '@preact/signals'

export function removeTabValue<T>(store: Signal<Map<string, T>>, id: string): void {
  const current = store.peek()
  if (!current.has(id)) return
  const next = new Map(current)
  next.delete(id)
  store.value = next
}
