// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { MarketplaceCloneForm } from './MarketplaceCloneForm'

const api = vi.hoisted(() => ({ addMarketplace: vi.fn() }))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => api }))
const root = document.createElement('div')
const button = (name: string) => [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === name)!
const nameField = () => root.querySelector<HTMLInputElement>('input[aria-label="Marketplace name"]')
const type = (input: HTMLInputElement, value: string) => act(() => {
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

it('lets the marketplace name itself and asks for a name only when that one is taken', async () => {
  const done = vi.fn()
  document.body.append(root)
  act(() => render(<MarketplaceCloneForm onDone={done} onCancel={() => {}} />, root))
  type(root.querySelector('input')!, 'team/plug')
  expect(nameField()).toBeNull()

  api.addMarketplace.mockRejectedValueOnce(new Error('offline'))
  await act(async () => button('Add').click())
  expect([api.addMarketplace.mock.lastCall, nameField()]).toEqual([[null, 'team/plug', null], null])

  api.addMarketplace.mockRejectedValueOnce(Object.assign(new Error('There is already a marketplace "opmarket".'), { code: 'MARKETPLACE_EXISTS' }))
  await act(async () => button('Retry').click())
  expect(root.textContent).toContain('already a marketplace "opmarket"')
  expect(document.activeElement).toBe(nameField())
  type(nameField()!, 'other')
  api.addMarketplace.mockResolvedValueOnce({ name: 'other' })
  await act(async () => button('Retry').click())
  expect(api.addMarketplace.mock.lastCall).toEqual(['other', 'team/plug', null])
  expect(done).toHaveBeenCalledExactlyOnceWith('other')
})
