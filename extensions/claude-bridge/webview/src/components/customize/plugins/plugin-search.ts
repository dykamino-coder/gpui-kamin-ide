function normalizeForSearch(str: string): string {
  return str.replace(/[-_]/g, ' ').toLowerCase()
}

export function pluginMatchesSearch(p: { name: string; description?: string }, q: string): boolean {
  if (!q) return true
  const nq = normalizeForSearch(q)
  return normalizeForSearch(p.name).includes(nq) || normalizeForSearch(p.description || '').includes(nq)
}
