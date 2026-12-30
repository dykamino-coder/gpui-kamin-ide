// A long marketplace only asks the host about the tiles in view. Share work
// between a plugin and its skills. A failed lookup can be retried on the next visit.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let observer: IntersectionObserver | undefined
const observed = new WeakMap<Element, (visible: boolean) => void>()
const queue = new Set<() => Promise<void>>()
const cache = new Map<string, { result: Promise<string | null>; size: number }>()
const maxDataUrl = 96 * 1024 / 3 * 4 + 32 // base64 and MIME prefix
let size = 0
let active = 0

function pump() {
  while (active < 4 && queue.size) {
    const task = queue.values().next().value!
    queue.delete(task)
    active++
    void task().finally(() => { active--; pump() })
  }
}

// Выход отменяет очередь и поздний результат. В DOM и состоянии остаются только видимые картинки.
export function whenVisible(tile: Element, load: (live: () => boolean) => Promise<void>, clear: () => void) {
  let revision = 0
  let visible = false
  const run = async () => {
    const current = revision
    const live = () => visible && current === revision
    if (!live()) return
    await load(live)
  }
  const update = (inside: boolean) => {
    if (inside === visible) return
    visible = inside
    revision++
    if (inside) {
      queue.add(run)
      pump()
    } else {
      queue.delete(run)
      clear()
    }
  }
  if (typeof IntersectionObserver === 'undefined') update(true)
  else {
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) observed.get(entry.target)?.(entry.isIntersecting)
    })
    observed.set(tile, update)
    observer.observe(tile)
  }
  return () => {
    visible = false
    queue.delete(run)
    observed.delete(tile)
    observer?.unobserve(tile)
  }
}

function forget(key: string) {
  size -= cache.get(key)?.size ?? 0
  cache.delete(key)
}

export function readIcon(bridge: KaminBridgeApi, key: string): Promise<string | null> {
  const saved = cache.get(key)
  if (saved) return saved.result
  const result = Promise.resolve().then(() => bridge.getCatalogIcon(key)).then(
    url => url && url.length <= maxDataUrl && /^data:image\/(?:png|jpeg|svg\+xml);base64,/.test(url) ? url : null, () => null,
  )
  const entry = { result, size: 0 }
  cache.set(key, entry)
  void result.then(url => {
    if (cache.get(key) !== entry) return
    // A connector can revoke its offer. Share only its in-flight request.
    if (!url || key.startsWith('server:')) return forget(key)
    entry.size = url.length
    size += entry.size
    while (size > 4 * 1024 * 1024 || cache.size > 512) forget(cache.keys().next().value!)
  })
  return result
}
