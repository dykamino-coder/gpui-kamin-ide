// @vitest-environment jsdom
//! Проверка реального стека окон, клавиатуры и границ одной записи хука.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HookEditor } from './HookEditor'

const root = document.createElement('div')
const opener = document.createElement('button')
const hooksSave = vi.fn()
const saved = vi.fn()
const cancel = vi.fn(() => render(null, root))
const button = (text: string) => [...root.querySelectorAll('button')].find(b => b.textContent === text)!
const dialog = () => root.querySelector<HTMLElement>('[role=dialog]')!
const command = () => root.querySelector('textarea')!
function type(value: string) {
  act(() => {
    command().value = value
    command().dispatchEvent(new Event('input', { bubbles: true }))
  })
}
function deferred() {
  let resolve!: (result: { ok: boolean; error?: string }) => void
  const promise = new Promise<Parameters<typeof resolve>[0]>(done => { resolve = done })
  return { promise, resolve }
}
function open() {
  opener.focus()
  act(() => render(<HookEditor onCancel={cancel} onSave={saved} />, root))
}
function escape() {
  act(() => {
    for (const type of ['keydown', 'keydown', 'keyup'])
      document.activeElement!.dispatchEvent(new KeyboardEvent(type, { key: 'Escape', bubbles: true, cancelable: true }))
  })
}
beforeEach(() => {
  vi.stubGlobal('kaminBridge', { hooksSave })
  document.body.append(opener, root)
  open()
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  opener.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('traps both Tab boundaries, closes the menu and test first, then restores the opener', () => {
  expect(dialog()?.getAttribute('aria-label')).toBe('New hook')
  const first = root.querySelector<HTMLButtonElement>('[aria-haspopup=menu]')!
  const last = button('Save')
  opener.focus()
  expect(dialog().contains(document.activeElement)).toBe(true)
  for (let i = 0; i < 20; i++) {
    for (const shiftKey of [true, false]) {
      const from = shiftKey ? first : last
      from.focus()
      from.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }))
      expect(document.activeElement).toBe(shiftKey ? last : first)
    }
  }
  act(() => first.click())
  escape()
  expect(first.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(first)
  const test = button('Test…')
  test.focus()
  act(() => test.click())
  expect(root.querySelectorAll('[role=dialog]')).toHaveLength(2)
  escape()
  expect(document.activeElement).toBe(test)
  expect(cancel).not.toHaveBeenCalled()
  escape()
  expect(cancel).toHaveBeenCalledOnce()
  expect(document.activeElement).toBe(opener)
})

it('keeps a draft until explicit discard, but closes immediately after reverting', () => {
  type('draft')
  command().focus()
  escape()
  expect(cancel).not.toHaveBeenCalled()
  expect(button('Keep editing')).toBeDefined()
  escape()
  expect(document.activeElement).toBe(command())
  act(() => dialog().parentElement!.click())
  act(() => button('Keep editing').click())
  expect(command().value).toBe('draft')
  type('')
  escape()
  expect(cancel).toHaveBeenCalledOnce()
  open()
  type('another')
  escape()
  act(() => button('Discard').click())
  expect(cancel).toHaveBeenCalledTimes(2)
  expect(document.activeElement).toBe(opener)
})

it('submits once even before repaint, keeps failed input and permits a single retry', async () => {
  const pending = deferred()
  hooksSave.mockReturnValue(pending.promise)
  type('echo value')
  const twice = () => { const save = button('Save'); save.click(); save.click() }
  act(twice)
  expect(hooksSave).toHaveBeenCalledOnce()
  expect(button('Saving…').disabled).toBe(true)
  escape()
  expect(cancel).not.toHaveBeenCalled()
  await act(async () => { pending.resolve({ ok: false, error: 'refused' }); await pending.promise })
  expect(root.querySelector('[role=alert]')?.textContent).toContain('refused')
  expect(command().value).toBe('echo value')
  hooksSave.mockResolvedValue({ ok: true })
  await act(async () => { twice(); await Promise.resolve() })
  expect(hooksSave).toHaveBeenCalledTimes(2)
  expect(saved).toHaveBeenCalledOnce()
})

it('ignores the previous form’s reply after reopening', async () => {
  const pending = deferred()
  hooksSave.mockReturnValue(pending.promise)
  act(() => button('Save').click())
  act(() => render(null, root))
  open()
  type('new draft')
  await act(async () => { pending.resolve({ ok: true }); await pending.promise })
  expect(saved).not.toHaveBeenCalled()
  expect(command().value).toBe('new draft')
})
