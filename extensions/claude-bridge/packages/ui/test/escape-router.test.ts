import { describe, expect, it, vi } from 'vitest'
import { escapePriority, registerEscapeLayer, routeEscape } from '../escape-router'

// A document without a DOM: listeners, the focused element and a window for blur.
function page(active: unknown = null) {
  const view = new EventTarget()
  return Object.assign(new EventTarget(), { activeElement: active, defaultView: view }) as unknown as Document & {
    activeElement: unknown
  }
}
const root = (inside: unknown) => () => ({ contains: (node: unknown) => node === inside }) as unknown as Element
function press(document: Document, init: Record<string, unknown> = {}): Event {
  const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', repeat: false, ...init })
  document.dispatchEvent(event)
  return event
}
const release = (document: Document) => document.dispatchEvent(Object.assign(new Event('keyup'), { key: 'Escape' }))

describe('escape router', () => {
  it('gives one physical press to the top layer only, and the next press after the key is released', () => {
    const document = page()
    const menu = vi.fn()
    const dialog = vi.fn()
    const offMenu = registerEscapeLayer(escapePriority.menu, menu, undefined, document)
    const offDialog = registerEscapeLayer(escapePriority.dialog, dialog, undefined, document)
    const first = press(document)
    expect(first.defaultPrevented).toBe(true)
    expect([dialog.mock.calls.length, menu.mock.calls.length]).toEqual([1, 0])
    press(document) // still held: consumed, nobody closes
    press(document, { repeat: true })
    expect(dialog).toHaveBeenCalledTimes(1)
    release(document)
    offDialog()
    press(document)
    expect(menu).toHaveBeenCalledTimes(1)
    offMenu()
  })

  it('ranks a layer opened from inside another above it, whatever its priority', () => {
    const inside = {}
    const document = page()
    const dialog = vi.fn()
    const offDialog = registerEscapeLayer(escapePriority.dialog, dialog, root(inside), document)
    document.activeElement = inside
    const completion = vi.fn()
    const offCompletion = registerEscapeLayer(escapePriority.completion, completion, undefined, document)
    press(document)
    expect([completion.mock.calls.length, dialog.mock.calls.length]).toEqual([1, 0])
    offCompletion()
    offDialog()
  })

  it('leaves Escape with a modifier, during composition or already handled to others', () => {
    const document = page()
    const close = vi.fn()
    const off = registerEscapeLayer(escapePriority.panel, close, undefined, document)
    for (const init of [
      { ctrlKey: true },
      { altKey: true },
      { metaKey: true },
      { shiftKey: true },
      { isComposing: true },
    ]) {
      expect(press(document, init).defaultPrevented).toBe(false)
    }
    expect(press(document, { key: 'Enter' }).defaultPrevented).toBe(false)
    expect(close).not.toHaveBeenCalled()
    off()
  })

  it('asks the fallback only when no layer is open, and latches the key when it takes the press', () => {
    const document = page()
    const event = () => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', repeat: false })
    const refuse = vi.fn(() => false)
    expect(routeEscape(event() as KeyboardEvent, refuse, document)).toBe(false)
    const take = vi.fn(() => true)
    const taken = event()
    expect(routeEscape(taken as KeyboardEvent, take, document)).toBe(true)
    expect(taken.defaultPrevented).toBe(true)
    // Held until keyup: the next press is consumed without asking anyone.
    expect(routeEscape(event() as KeyboardEvent, take, document)).toBe(true)
    expect(take).toHaveBeenCalledTimes(1)
  })

  it('stops listening once the last layer is released', () => {
    const document = page()
    const close = vi.fn()
    const off = registerEscapeLayer(escapePriority.panel, close, undefined, document)
    off()
    off() // a second release is a no-op
    expect(press(document).defaultPrevented).toBe(false)
    expect(close).not.toHaveBeenCalled()
  })

  it('a blur of the window releases a held key', () => {
    const document = page()
    const close = vi.fn()
    const off = registerEscapeLayer(escapePriority.panel, close, undefined, document)
    press(document)
    document.defaultView!.dispatchEvent(new Event('blur'))
    press(document)
    expect(close).toHaveBeenCalledTimes(2)
    off()
  })
})
