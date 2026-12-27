import type { RuleFile } from '../pty/rule-files'

interface Index {
  readFailed: boolean
  roots: string[]
  rules: RuleFile[]
  diagnostics: [string, unknown][]
}
const indexes = new Map<string, Index>()

// Publication and removal are synchronous at the point the live tree changes.
// Do not even stat the source tree on the tool-result path.
export function invalidateRules(root: string) {
  for (const [key, index] of indexes) if (index.roots.includes(root)) indexes.delete(key)
}

export function ruleIndex(key: string, load: () => Index) {
  const index = indexes.get(key) ?? load()
  // An incomplete snapshot must be retried even without a new publication.
  if (index.readFailed) return index
  indexes.delete(key)
  indexes.set(key, index)
  if (indexes.size > 32) indexes.delete(indexes.keys().next().value!)
  return index
}
