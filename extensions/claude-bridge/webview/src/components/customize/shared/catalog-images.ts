// A long marketplace only asks the host about the tiles in view. Share work
// between an installed plugin and its skills, including negative lookups.
import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

let observer: IntersectionObserver | undefined
const visible = new WeakMap<Element, () => void>()
const queue = new Set<() => Promise<void>>()
const cached = new Map<string, { result: Promise<string | null>; until: number; size: number }>()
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

export function whenVisible(tile: Element, task: () => Promise<void>): () => void {
  const start = () => {
    observer?.unobserve(tile)
    visible.delete(tile)
    queue.add(task)
    pump()
  }
  if (typeof IntersectionObserver === 'undefined') start()
  else {
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) if (entry.isIntersecting) visible.get(entry.target)?.()
    })
    visible.set(tile, start)
    observer.observe(tile)
  }
  return () => {
    visible.delete(tile)
    observer?.unobserve(tile)
    queue.delete(task)
  }
}

function forget(key: string) {
  size -= cached.get(key)?.size ?? 0
  cached.delete(key)
}

export function readIcon(bridge: KaminBridgeApi, key: string): Promise<string | null> {
  const saved = cached.get(key)
  if (saved && saved.until > Date.now()) return saved.result
  forget(key)
  const result = Promise.resolve().then(() => bridge.getCatalogIcon(key)).then(
    url => url && /^data:image\/(?:png|jpeg|svg\+xml);base64,/.test(url) ? url : null, () => null,
  )
  const entry = { result, until: Date.now() + 60_000, size: 0 }
  cached.set(key, entry)
  void result.then(url => {
    if (cached.get(key) !== entry) return
    entry.size = url?.length ?? 0
    size += entry.size
    while (size > 8 * 1024 * 1024 || cached.size > 512) forget(cached.keys().next().value!)
  })
  return result
}
