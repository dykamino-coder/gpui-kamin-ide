function normalizeForSearch(str: string): string {
  return str.replace(/[-_]/g, ' ').toLowerCase()
}

export function pluginMatchesSearch(p: { name: string; description?: string }, q: string): boolean {
  if (!q) return true
  const nq = normalizeForSearch(q)
  return normalizeForSearch(p.name).includes(nq) || normalizeForSearch(p.description || '').includes(nq)
}

/** The installed plugins that match, those turned off after the rest. */
export function installedInOrder<P extends { name: string; description?: string; enabled?: boolean }>(plugins: P[], search: string): P[] {
  const found = plugins.filter((p) => pluginMatchesSearch(p, search))
  return [...found.filter((p) => p.enabled !== false), ...found.filter((p) => p.enabled === false)]
}
