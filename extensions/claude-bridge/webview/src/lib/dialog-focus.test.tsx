// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { useRef } from 'preact/hooks'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useDialogFocus } from './dialog-focus'
import { bindDialogFocus } from '@kamin/bridge-ui/dialog-focus'
import { registerEscapeLayer, escapePriority, useEscapeLayer } from './escape-router'

const close = vi.fn()
function Dialog({ id, open }: { id: string; open: boolean }) {
  const root = useRef<HTMLDivElement>(null)
  useDialogFocus(open, root)
  useEscapeLayer(open, escapePriority.dialog, close, () => root.current)
  return open ? <div id={id} ref={root} tabIndex={-1}><button id={`${id}1`}>One</button><button disabled>Off</button><button id={`${id}2`}>Two</button></div> : null
}

let host: HTMLDivElement
let composer: HTMLTextAreaElement
const show = (...open: string[]) =>
  act(() => render(<>{['a', 'b'].map(id => <Dialog key={id} id={id} open={open.includes(id)} />)}</>, host))
const focused = () => document.activeElement?.id
/** What a page without the system focus does: the focus moves and no event says so. */
function silently(move: () => void) {
  const mute = (event: Event) => event.stopImmediatePropagation()
  window.addEventListener('focusin', mute, true)
  move()
  window.removeEventListener('focusin', mute, true)
}
function press(key: string, shiftKey = false) {
  const event = new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(event)
  document.dispatchEvent(new KeyboardEvent('keyup', { key, bubbles: true }))
  return event
}

beforeEach(() => {
  close.mockClear()
  composer = document.createElement('textarea')
  composer.id = 'prompt-input'
  host = document.createElement('div')
  document.body.append(composer, host)
})
afterEach(() => {
  act(() => render(null, host))
  document.body.replaceChildren()
})

it.each([
  ['the page gets the focus', () => window.dispatchEvent(new Event('focus'))],
  ['the page is shown', () => document.dispatchEvent(new Event('visibilitychange'))],
])('takes the focus it lost unnoticed when %s', (_when, happen) => {
  show('a')
  expect(focused()).toBe('a')
  silently(() => composer.focus())
  expect(focused()).toBe('prompt-input')
  happen()
  expect(focused()).toBe('a')
})

it('a key pressed outside goes to the dialog, not to what is under it', () => {
  const under = vi.fn()
  composer.addEventListener('keydown', under)
  show('a')
  silently(() => composer.focus())
  expect(press('Enter').defaultPrevented).toBe(true)
  expect(focused()).toBe('a')
  silently(() => (document.activeElement as HTMLElement).blur())
  expect(document.activeElement).toBe(document.body)
  press('Escape')
  expect(close).toHaveBeenCalledOnce()
  expect(under).not.toHaveBeenCalled()
})

it('Tab goes round the controls of the dialog and never leaves it', () => {
  show('a')
  press('Tab')
  expect(focused(), 'from the dialog itself').toBe('a1')
  expect(press('Tab').defaultPrevented, 'between controls the browser moves it').toBe(false)
  document.getElementById('a2')!.focus()
  expect(press('Tab').defaultPrevented).toBe(true)
  expect(focused(), 'after the last one').toBe('a1')
  press('Tab', true)
  expect(focused(), 'before the first one').toBe('a2')
  silently(() => (document.activeElement as HTMLElement).blur())
  press('Tab')
  expect(focused(), 'from nowhere it comes back').toBe('a')
})

it('returns the focus to the element that had it', () => {
  const button = document.body.appendChild(document.createElement('button'))
  button.focus()
  show('a')
  show()
  expect(document.activeElement).toBe(button)
})

it('returns the focus to the message box when nothing had it, or it is gone', () => {
  show('a')
  show()
  expect(focused()).toBe('prompt-input')
  const button = document.body.appendChild(document.createElement('button'))
  button.focus()
  show('a')
  button.remove()
  show()
  expect(focused()).toBe('prompt-input')
})

it('of two open dialogs the upper one holds the focus, and gives it back to the lower', () => {
  show('a')
  show('a', 'b')
  expect(focused()).toBe('b')
  document.querySelector<HTMLElement>('#a button')!.focus()
  expect(focused()).toBe('b')
  show('a')
  expect(focused()).toBe('a')
})


it('closes only the upper dialog and preserves the form, focus and scroll lock below', () => {
  const original = document.body.style.overflow
  document.body.style.overflow = 'auto'
  composer.focus()
  const form = document.createElement('div')
  form.tabIndex = -1
  form.innerHTML = '<input autofocus value="Example"><button tabindex="-1">Skip</button><button disabled>Wait</button>'
  const notice = document.createElement('div')
  notice.tabIndex = -1
  notice.innerHTML = '<button autofocus>Dismiss</button>'
  host.append(form, notice)
  const layers = new Set<() => void>()
  function open(current: HTMLElement) {
    function close() {
      unregister()
      restore()
      current.remove()
      layers.delete(close)
    }
    const unregister = registerEscapeLayer(escapePriority.dialog, close, () => current)
    const restore = bindDialogFocus({ current }, {
      initial: () => current.querySelector<HTMLElement>('[autofocus]'),
      lockScroll: true,
    })
    layers.add(close)
  }
  try {
    open(form)
    const input = form.querySelector('input')!
    expect(document.activeElement).toBe(input)
    expect(press('Tab').defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(input)
    open(notice)
    expect(document.activeElement).toBe(notice.firstElementChild)
    press('Escape')
    expect(notice.isConnected).toBe(false)
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('Example')
    expect(document.body.style.overflow).toBe('hidden')
    press('Escape')
    expect(form.isConnected).toBe(false)
    expect(document.activeElement).toBe(composer)
    expect(document.body.style.overflow).toBe('auto')
  } finally {
    for (const close of [...layers].reverse()) close()
    document.body.style.overflow = original
  }
})

it('makes only the top dialog interactive and releases its siblings in order', async () => {
  await show('a')
  expect(composer.inert).toBe(true)
  await show('a', 'b')
  expect(document.getElementById('a')!.inert).toBe(true)
  expect(document.getElementById('b')!.inert).not.toBe(true)
  await show('a')
  expect(document.getElementById('a')!.inert).toBe(false)
  expect(composer.inert).toBe(true)
  await show()
  expect(composer.inert).toBe(false)
})
