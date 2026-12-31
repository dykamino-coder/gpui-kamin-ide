/** How Bridge keeps only the latest entries of a map: a replaced one becomes the
 *  newest, and past `limit` the oldest goes. A store that counts bytes, or has to
 *  end what it drops, does it itself. */
export function keepLatest<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > limit) map.delete(map.keys().next().value!)
}

/** The same for a set. */
export function addLatest<T>(set: Set<T>, value: T, limit: number): void {
  set.delete(value)
  set.add(value)
  if (set.size > limit) set.delete(set.values().next().value!)
}
