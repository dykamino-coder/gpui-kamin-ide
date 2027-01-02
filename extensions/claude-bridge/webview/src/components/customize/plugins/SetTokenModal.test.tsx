// @vitest-environment jsdom
// Keyboard submission follows the state of Save, never the separate Clear action.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SetTokenModal } from './SetTokenModal'

const root = document.createElement('div')
const save = vi.fn(async () => ({ ok: true }))
const close = vi.fn()
beforeEach(async () => {
  vi.stubGlobal('kaminBridge', { setMarketplaceAuth: save })
  document.body.append(root)
  await act(() => render(<SetTokenModal marketplaceName="Sample" onClose={close} />, root))
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('opens a labelled dialog and ignores Enter until there is a value', async () => {
  const dialog = root.querySelector('[role="dialog"]')!
  expect(dialog.getAttribute('aria-label')).toBe('Sample — access token')
  const input = dialog.querySelector<HTMLInputElement>('input[type=password]')!
  const enter = () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })) }
  for (const value of ['', '   ', ' sample ']) {
    await act(() => { input.value = value; input.dispatchEvent(new Event('input')) })
    await act(enter)
    expect(save).toHaveBeenCalledTimes(value.trim() ? 1 : 0)
  }
  expect(save).toHaveBeenCalledWith('Sample', { username: 'oauth2', token: 'sample' })
  expect(close).toHaveBeenCalledOnce()
})

it('keeps the token on outside click and sends only once on Enter followed by Save', async () => {
  const input = root.querySelector<HTMLInputElement>('input[type=password]')!
  act(() => { input.value = 'example'; input.dispatchEvent(new Event('input')) })
  act(() => root.querySelector('[role=dialog]')!.parentElement!.click())
  expect(close).not.toHaveBeenCalled()
  act(() => root.querySelector<HTMLButtonElement>('[aria-label="Discard changes?"] button')!.click())
  expect(input.value).toBe('example')
  const button = [...root.querySelectorAll('button')].find(b => b.textContent === 'Save token')!
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    button.click()
    await Promise.resolve()
  })
  expect(save).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
})

it('keeps clearing a separate explicit action', async () => {
  const clear = [...root.querySelectorAll('button')].find(b => b.textContent === 'Clear credentials')!
  await act(() => clear.click())
  expect(save).toHaveBeenCalledWith('Sample', null)
})
