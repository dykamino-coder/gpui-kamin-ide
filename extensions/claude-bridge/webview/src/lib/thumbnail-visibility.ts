export type ThumbnailSize = { width: number; height: number }
type Watch = { size?: ThumbnailSize; update: (near: boolean, space?: ThumbnailSize) => void }

// One pair of observers per view regardless of transcript length.
function thumbnailObservers(root: Element | null) {
  const watches = new Map<Element, Watch>()
  // content-visibility can report a zero rectangle once a row is offscreen.
  const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(entries => {
    for (const { target, contentRect: { width, height } } of entries) {
      const watch = watches.get(target)
      // Layout can settle before decode finishes, with no later resize notification.
      if (watch && width && height && target.querySelector('img')) watch.size = { width, height }
    }
  })
  const visibility = new IntersectionObserver(entries => {
    for (const { target, isIntersecting, boundingClientRect } of entries) {
      const watch = watches.get(target)
      if (!watch) continue
      const image = target.querySelector('img')
      if (!isIntersecting && image) {
        const { width, height } = boundingClientRect
        if (width && height) watch.size = { width, height }
      }
      watch.update(isIntersecting, isIntersecting && image?.complete ? undefined : watch.size)
    }
  }, { root, rootMargin: '300px' })

  return (node: Element, update: Watch['update']) => {
    watches.set(node, { update })
    resize?.observe(node)
    visibility.observe(node)
    return () => {
      watches.delete(node)
      visibility.unobserve(node)
      resize?.unobserve(node)
      if (!watches.size) {
        visibility.disconnect()
        resize?.disconnect()
        observers.delete(root)
      }
    }
  }
}

const observers = new Map<Element | null, ReturnType<typeof thumbnailObservers>>()

export function observeThumbnail(node: Element, update: Watch['update']) {
  // Запас видимости должен расширять сам скроллер: margin viewport
  // не пересекает clipping вложенной ленты, и соседняя миниатюра исчезала.
  const root = node.closest('.chat-panel')
  let observe = observers.get(root)
  if (!observe) { observe = thumbnailObservers(root); observers.set(root, observe) }
  return observe(node, update)
}
