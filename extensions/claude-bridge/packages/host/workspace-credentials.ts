import { createHash } from 'node:crypto'

export const WORKSPACE_CREDENTIAL = '[workspace credential]'

/** Persistent identity shared by drafts, open sessions and outstanding submissions. */
export function workspaceScope(root: string, serverUrl: string, token: string): string {
  return createHash('sha256').update(JSON.stringify([root, serverUrl, token])).digest('hex')
}

/** Snapshot outbound values so subsequent host mutations cannot change a queued frame. */
export function createWorkspaceRedactor(token: string) {
  if (!token) throw new Error('A configured workspace token is required')
  function redact(value: unknown): unknown {
    if (typeof value === 'string') {
      return value.includes(token) ? value.replaceAll(token, WORKSPACE_CREDENTIAL) : value
    }
    if (Array.isArray(value)) return value.map(redact)
    if (!value || typeof value !== 'object') return value
    const source = value as Record<string, unknown>
    const copy: Record<string, unknown> = {}
    // Avoid entries and intermediate pair arrays for every transcript row.
    for (const key in source) {
      if (!Object.hasOwn(source, key)) continue
      const item = redact(source[key])
      if (key === '__proto__') {
        Object.defineProperty(copy, key, { value: item, enumerable: true, writable: true, configurable: true })
      } else copy[key] = item
    }
    return copy
  }
  return redact
}
