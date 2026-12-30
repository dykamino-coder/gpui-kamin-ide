// Two source pixels in the empty left margin of a scanline. The first
// identifies the row to keyed_sprite_fragment, the second carries the ink
// coverage and the protected horizontal interval, rounded outwards.
// The two 2 × 32 buffers have no relationship to the length of the chat.
const tag = [17, 143, 219, 255]
const obstacles = [
  '.conv-seg-strip', '[role=alert]', '[role=menu]', '[role=tooltip]', '[role=dialog]',
  '.session-actions', '.session-targets', '.slash-autocomplete', '.dropdown-menu',
  '[role=listbox]', '[role=alertdialog]', '[data-feed-cover]',
].join(',')

export function edgeRow(
  strength: number, y: number, scale: number, boxes: readonly DOMRect[],
): number[] {
  let left = 255, right = 0
  for (const box of boxes) {
    if (y < box.top - 2 || y > box.bottom + 2) continue
    // A backdrop covering the margin leaves no space for metadata.
    if (box.left * scale < 2 && box.right > 0 && box.width > 32)
      return [0, 0, 0, 0, 0, 0, 0, 0]
    left = Math.min(left, Math.floor((box.left - 2) * scale / 16))
    right = Math.max(right, Math.ceil((box.right + 2) * scale / 16))
  }
  return [...tag, Math.round(255 * strength), Math.max(0, left), Math.min(255, right), 255]
}

export function edgeStrip(area: HTMLElement, side: 'top' | 'bottom') {
  const canvas = document.createElement('canvas')
  canvas.dataset.edge = side
  canvas.width = 2
  canvas.height = 32
  canvas.setAttribute('aria-hidden', 'true')
  canvas.style.cssText = 'position:absolute;left:0;pointer-events:none;contain:strict;image-rendering:pixelated;z-index:2147483647'
  canvas.style[side] = '0'
  const context = canvas.getContext('2d', { willReadFrequently: true })
  // Cache one 256-byte buffer per observed depth. Crossing an end repeatedly
  // changes no layout and allocates no new image or per-pixel arrays.
  const frames = new Map<number, ImageData>()
  let boxes: DOMRect[] = []
  let scale = 0, origin = 0, width = 0, shown = -1
  function paint() {
    if (!context) return
    if (shown < 0 || !width) {
      canvas.remove()
      return
    }
    if (!shown && !canvas.parentElement) return
    let image = frames.get(shown)
    if (!image) {
      image = context.createImageData(2, 32)
      for (let i = 0; i < shown; i++) {
        const y = origin + (side === 'top' ? 1 : -1) * (i + .5) / scale
        const value = 1 - (shown - i - .5) / width
        image.data.set(edgeRow(value, y, scale, boxes), 8 * (side === 'top' ? i : 31 - i))
      }
      frames.set(shown, image)
    }
    context.putImageData(image, 0, 0)
    if (!canvas.parentElement) area.appendChild(canvas)
  }
  return {
    place(rect: DOMRect, depth: number, ratio: number) {
      if (scale === ratio && width === depth && origin === rect[side]) return
      scale = ratio
      width = depth
      origin = rect[side]
      canvas.style.width = 2 / scale + 'px'
      canvas.style.height = 32 / scale + 'px'
      frames.clear()
      shown = -1
    },
    show(depth: number) {
      if (shown === depth) return
      shown = depth
      paint()
    },
    protect(rects: DOMRect[]) { boxes = rects; frames.clear(); paint() },
    remove: () => canvas.remove(),
  }
}

// Track floating UI only. Text deltas and changes to the scroll position do
// not require walking the transcript or measuring its rows.
export function watchObstacles(update: (boxes: DOMRect[]) => void) {
  const tracked = new Set<Element>()
  let last = ''
  function measure() {
    const boxes = [...tracked].map(el => {
      // Modal backdrops occupy the page including the two margin pixels.
      const surface = el.matches('[aria-modal=true]') ? el.parentElement : el
      return surface!.getBoundingClientRect()
    }).filter(b => b.width && b.height)
    const key = boxes.map(b => [b.left, b.top, b.right, b.bottom].join(',')).join('|')
    if (key === last) return
    last = key
    update(boxes)
  }
  const bounds = new ResizeObserver(measure)
  function add(node: Element) {
    if (tracked.has(node)) return
    tracked.add(node)
    bounds.observe(node)
  }
  const observer = new MutationObserver(records => {
    let changed = false
    for (const record of records) {
      if (record.type === 'attributes') {
        if (tracked.has(record.target as Element)) changed = true
        continue
      }
      for (const node of record.addedNodes) {
        if (!(node instanceof Element) || node instanceof HTMLCanvasElement) continue
        const size = tracked.size
        if (node.matches(obstacles)) add(node)
        node.querySelectorAll(obstacles).forEach(add)
        changed ||= size !== tracked.size
      }
    }
    for (const el of tracked) {
      if (el.isConnected) continue
      bounds.unobserve(el)
      tracked.delete(el)
      changed = true
    }
    if (changed) measure()
  })
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style', 'class'] })
  document.querySelectorAll(obstacles).forEach(add)
  measure()
  return { measure, stop() { bounds.disconnect(); observer.disconnect() } }
}
