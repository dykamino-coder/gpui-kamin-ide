// One recipient per physical Escape press, in the document receiving focus.
export const escapePriority = { panel: 10, completion: 20, menu: 30, submenu: 40, dialog: 50 }
interface Layer {
  priority: number
  close: () => boolean | void
  root?: () => Element | null
  rank: number
}
interface Router {
  layers: Layer[]
  users: number
  held: boolean
  capture: (event: KeyboardEvent) => void
  releaseKey: (event: KeyboardEvent) => void
  blur: () => void
}
const routers = new WeakMap<Document, Router>()

function state(document: Document): Router {
  let router = routers.get(document)
  if (!router) {
    router = {
      layers: [],
      users: 0,
      held: false,
      capture: (event) => {
        routeEscape(event, undefined, document)
      },
      releaseKey: (event) => {
        if (event.key === 'Escape') releaseHold()
      },
      blur: () => {
        releaseHold()
      },
    }
    function releaseHold(): void {
      router!.held = false
      if (!router!.users) {
        document.removeEventListener('keyup', router!.releaseKey, true)
        document.defaultView?.removeEventListener('blur', router!.blur)
      }
    }
    routers.set(document, router)
  }
  return router
}
function consume(event: KeyboardEvent): void {
  event.preventDefault()
  event.stopImmediatePropagation()
}
export function routeEscape(
  event: KeyboardEvent,
  fallback?: () => boolean,
  document: Document = globalThis.document,
): boolean {
  if (event.key !== 'Escape' || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
    return false
  if (event.defaultPrevented) return true
  const router = state(document)
  if (event.repeat || router.held) {
    consume(event)
    return true
  }
  // Registration records logical nesting once. Dispatch scans each layer once.
  let recipient: Layer | undefined
  for (const layer of router.layers) {
    if (!recipient || layer.rank >= recipient.rank) recipient = layer
  }
  if (recipient) {
    router.held = true
    consume(event)
    recipient.close()
    return true
  }
  if (fallback?.()) {
    router.held = true
    consume(event)
    return true
  }
  return false
}
export function retainEscapeRouter(document: Document = globalThis.document): () => void {
  const router = state(document)
  if (++router.users === 1) {
    document.addEventListener('keydown', router.capture, true)
    document.addEventListener('keyup', router.releaseKey, true)
    document.defaultView?.addEventListener('blur', router.blur)
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--router.users !== 0) return
    document.removeEventListener('keydown', router.capture, true)
    // A closing layer may be the last user. Keep the physical-key latch alive
    // until release, even if another layer mounts before that keyup.
    if (!router.held) {
      document.removeEventListener('keyup', router.releaseKey, true)
      document.defaultView?.removeEventListener('blur', router.blur)
    }
  }
}
export function registerEscapeLayer(
  priority: number,
  close: Layer['close'],
  root?: Layer['root'],
  document: Document = globalThis.document,
): () => void {
  const router = state(document)
  const release = retainEscapeRouter(document)
  let rank = priority
  const origin = document.activeElement
  for (const parent of router.layers) {
    const parentRoot = parent.root?.()
    if (origin && parentRoot?.contains(origin)) rank = Math.max(rank, parent.rank + 1)
  }
  const layer: Layer = { priority, close, root, rank }
  router.layers.push(layer)
  return () => {
    const index = router.layers.indexOf(layer)
    if (index < 0) return
    router.layers.splice(index, 1)
    release()
  }
}
