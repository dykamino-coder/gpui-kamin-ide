// Снимки только для текущей страницы. После изменения любой вкладки перечитываем все.
const lists = new Map<string, unknown>()

export function invalidatePlugins() {
  lists.clear()
}

export function readPluginsCache<T>(key: string): T | null {
  return (lists.get(key) as T | undefined) ?? null
}

export function writePluginsCache(key: string, data: unknown): void {
  lists.delete(key)
  lists.set(key, data)
  if (lists.size > 8) lists.delete(lists.keys().next().value!)
}
