// Снимки только для текущей страницы. После изменения любой вкладки перечитываем все.
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'
const lists = new Map<string, unknown>()

export function invalidatePlugins() {
  lists.clear()
}

export function readPluginsCache<T>(key: string): T | null {
  return (lists.get(key) as T | undefined) ?? null
}

export function writePluginsCache(key: string, data: unknown): void {
  keepLatest(lists, key, data, 8)
}
