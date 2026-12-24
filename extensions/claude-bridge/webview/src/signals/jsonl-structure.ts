// The entries signal triggers renders. These non-reactive versions describe
// what changed since a cached render, even across several writes or tab switches.
// A global counter prevents a reopened tab from hitting a closed tab's version.
interface Structure {
  version: number
  beforeRewrite: number
  rewrite: number
  from: number
  prepended: number
}
const versions = new Map<string, Structure>()
let sequence = 0

export function getJsonlStructureVersion(tabId: string): number {
  return versions.get(tabId)?.version ?? 0
}

/** Text-only stream updates need no bump. Infinity means a verified append. */
export function bumpStructureVersion(tabId: string, from = 0, prepended = 0): void {
  const version = ++sequence
  const prior = versions.get(tabId)
  if (from === Infinity && prior) prior.version = version
  else versions.set(tabId, {
    version, beforeRewrite: prior?.version ?? 0, rewrite: version, from: prior ? from : 0, prepended,
  })
}

/** Only one verified prepend with no intervening append can reuse a cached suffix. */
export function prependedSince(tabId: string, since: number, version: number): number {
  const state = versions.get(tabId)
  return state && state.version === version && state.rewrite === version && state.beforeRewrite === since
    ? state.prepended : 0
}

/** Earlier rewrites are no longer tracked. Recompute on any uncertainty. */
export function unchangedPrefix(tabId: string, since: number): number {
  const state = versions.get(tabId)
  if (!state) return 0
  if (state.rewrite <= since) return Infinity
  return state.beforeRewrite === since ? state.from : 0
}

export function forgetStructure(tabId: string): void {
  versions.delete(tabId)
}
