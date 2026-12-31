// A native prompt still uses the same page field and button. Enter belongs to the IME first.
// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import modal from '@kamin/bridge-ui/Modal.module.css'
import button from '@kamin/bridge-ui/Button.module.css'
import field from '@kamin/bridge-ui/Field.module.css'
import { installBrowserEffects } from './browser-effects'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

it('keeps composition in the directory field and accepts the final value exactly once', async () => {
  let send!: (message: unknown) => void
  const postMessage = vi.fn()
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open') }
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', '') }
  installBrowserEffects({
    postMessage,
    onHostMessage: (listener: typeof send) => { send = listener },
  } as never)
  const payload = { defaultPath: '/project' }
  send({ kind: 'event', channel: 'workspace:effect', args: [{ id: 'dir', operation: 'container-folder', payload }] })
  const dialog = document.querySelector('dialog')!
  const input = dialog.querySelector('input')!
  const [select, cancel] = dialog.querySelectorAll('button')
  expect(dialog.classList.contains(modal.modal)).toBe(true)
  expect(input.classList.contains(field.input)).toBe(true)
  expect(select.classList.contains(button.primary)).toBe(true)
  expect(cancel.classList.contains(button.ghost)).toBe(true)
  const enter = (init: KeyboardEventInit) => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ...init }))
  enter({ isComposing: true })
  enter({ repeat: true })
  expect(select.disabled).toBe(false)
  input.value = '/project/source'
  enter({})
  expect(select.disabled).toBe(true)
  await vi.waitFor(() => expect(dialog.isConnected).toBe(false))
  expect(postMessage.mock.calls.filter(([msg]) => msg.channel === 'workspace:effect-result'))
    .toEqual([[{ kind: 'send', channel: 'workspace:effect-result', args: ['dir', '/project/source'] }]])
})
