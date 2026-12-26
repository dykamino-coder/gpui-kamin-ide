// Bound both source and rendered markup: a small number of highlighted
// answers can be larger than hundreds of ordinary chat messages.
const RENDER_CACHE_LIMIT = 256
const RENDER_CACHE_CHARS = 1024 * 1024
let cachedChars = 0
const renderCache = new Map<string, string>()

export function cacheGet(key: string): string | undefined {
  const hit = renderCache.get(key)
  if (hit !== undefined) {
    // Move to the end (most-recently used) so it survives eviction longer.
    renderCache.delete(key)
    renderCache.set(key, hit)
  }
  return hit
}

export function cacheSet(key: string, value: string): void {
  // Only called on a miss. Oversized output must not evict the whole cache.
  const size = key.length + value.length
  if (size > RENDER_CACHE_CHARS) return
  while (renderCache.size >= RENDER_CACHE_LIMIT || cachedChars + size > RENDER_CACHE_CHARS) {
    const oldest = renderCache.entries().next().value
    if (!oldest) break
    cachedChars -= oldest[0].length + oldest[1].length
    renderCache.delete(oldest[0])
  }
  renderCache.set(key, value)
  cachedChars += size
}
