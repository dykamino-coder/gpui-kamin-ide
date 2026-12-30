// A long marketplace only asks the host about the tiles in view. Share work
// between a plugin and its skills. A failed lookup can be retried on the next visit.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let observer: IntersectionObserver | undefined
const observed = new WeakMap<Element, (visible: boolean) => void>()
const queue = new Set<() => Promise<void>>()
const cache = new Map<string, { result: Promise<string | null>; until: number; size: number }>()
const ttl = 60_000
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
  let timer: ReturnType<typeof setTimeout>
  let visible = false
  const run = async () => {
    const current = revision
    const live = () => visible && current === revision
    if (!live()) return
    await load(live)
    if (live()) timer = setTimeout(schedule, ttl)
  }
  const schedule = () => {
    if (!visible) return
    queue.add(run)
    pump()
  }
  const update = (inside: boolean) => {
    if (inside === visible) return
    visible = inside
    revision++
    if (inside) schedule()
    else {
      clearTimeout(timer)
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
    clearTimeout(timer)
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
  if (saved && saved.until > Date.now()) return saved.result
  forget(key)
  const result = Promise.resolve().then(() => bridge.getCatalogIcon(key)).then(
    url => url && url.length <= 44000 && /^data:image\/png;base64,/.test(url) ? url : null, () => null,
  )
  const entry = { result, until: Date.now() + ttl, size: 0 }
  cache.set(key, entry)
  void result.then(url => {
    if (cache.get(key) !== entry) return
    if (!url) return forget(key)
    entry.size = url.length
    size += entry.size
    while (size > 4 * 1024 * 1024 || cache.size > 512) forget(cache.keys().next().value!)
  })
  return result
}
