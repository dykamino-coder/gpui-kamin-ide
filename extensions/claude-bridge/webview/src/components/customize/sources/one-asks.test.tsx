// @vitest-environment jsdom
// Every chat has its page. What concerns the whole program is asked in one of them.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceOffer } from '@kamin/bridge-contracts/extension-source'

const skill = (name: string) => ({ key: `skill/${name}`, kind: 'skill' as const, name, state: 'new' as const })
const offer: SourceOffer = { left: 2, list: { source: 'claude', items: [skill('a'), skill('b')], unreadable: [] } }
const bridge = vi.hoisted(() => ({
  getSources: vi.fn(), getSourceOffer: vi.fn(), takeFromSource: vi.fn(), listSource: vi.fn(),
  putOffSource: vi.fn(async () => {}), onSourceProgress: () => () => {},
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { SourceOfferModal } from './SourceOfferModal'
import { hasToken, initializing, onePage } from '../../../signals/ui'

const root = document.createElement('div')
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const chosen = async (front: boolean) => { await act(() => { onePage.value = { name: 'Harbour', front } }); await settle() }
const boxes = () => [...root.querySelectorAll<HTMLInputElement>('[data-source-item] input')].map(({ checked }) => checked)
const press = async (name: RegExp) => { await act(() => [...root.querySelectorAll('button')].find(({ textContent }) => name.test(textContent!))!.click()); await settle() }

beforeEach(async () => {
  vi.clearAllMocks()
  bridge.getSources.mockResolvedValue([{ id: 'claude', name: 'Claude Code', folder: '~/.claude' }])
  bridge.getSourceOffer.mockResolvedValue(offer)
  document.body.append(root)
  hasToken.value = true
  initializing.value = true
  onePage.value = undefined
  await act(() => render(<SourceOfferModal />, root))
  await settle()
})
afterEach(() => { render(null, root); root.remove(); onePage.value = undefined })

it('does not read before the page knows whether it is the chosen one', async () => {
  expect(bridge.getSources).not.toHaveBeenCalled()
  await act(() => { onePage.value = { name: 'Harbour', front: false }; initializing.value = false })
  await settle()
  expect(bridge.getSources).not.toHaveBeenCalled()
  await chosen(true)
  expect(boxes()).toHaveLength(2)
})

it('goes with the chosen chat, keeps what is selected, and is gone once another page has the answer', async () => {
  await act(() => { initializing.value = false })
  await chosen(true)
  await act(() => root.querySelector<HTMLInputElement>('[data-source-item="skill/a"] input')!.click())
  const selected = boxes()
  await chosen(false)
  expect(root.textContent).toBe('')
  await chosen(true)
  expect(boxes()).toEqual(selected)
  await chosen(false)
  bridge.getSourceOffer.mockResolvedValue({ left: 2 })
  await chosen(true)
  expect(root.textContent).toBe('')
})

it('sees a transfer to its end in the page it was begun in', async () => {
  let done = (_: unknown): void => {}
  bridge.takeFromSource.mockReturnValue(new Promise((resolve) => { done = resolve }))
  bridge.listSource.mockResolvedValue({ source: 'claude', items: [], unreadable: [] })
  await act(() => { initializing.value = false })
  await chosen(true)
  await act(() => root.querySelector<HTMLInputElement>('label input')!.click())
  if (!boxes().includes(true)) await act(() => root.querySelector<HTMLInputElement>('label input')!.click())
  await press(/^Bring/)
  await chosen(false)
  expect(root.querySelector('[role=dialog]')).not.toBeNull()
  await act(async () => { done({ brought: ['skill/a', 'skill/b'], failed: [] }) })
  await settle()
  expect(root.textContent).toContain('2 items brought into Bridge.')
  await press(/^(Done|Close)$/)
  expect(root.textContent).toBe('')
})
