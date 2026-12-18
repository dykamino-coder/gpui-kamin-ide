// Состояние переживает виртуализацию строки; история не удерживает весь текст.
const expanded = new Map<string, boolean>()
const slots = new Map<string, number>()
function trim<T>(map: Map<string, T>) {
  if (map.size > 1024) map.delete(map.keys().next().value!)
}
export function userTextExpanded(key: string): boolean { return expanded.get(key) ?? false }
export function rememberUserText(key: string, value: boolean) { expanded.set(key, value); trim(expanded) }
export function queueSlot(key: string, pending: boolean, width = 0): number | undefined {
  if (pending) { slots.set(key, Math.max(slots.get(key) ?? 0, width)); trim(slots) }
  return slots.get(key)
}
