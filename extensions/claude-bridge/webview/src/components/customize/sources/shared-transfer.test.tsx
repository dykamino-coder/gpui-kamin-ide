// @vitest-environment jsdom
// A transfer belongs to the program: a window that was closed, hidden or opened later sees the same one.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceItem, SourceList, SourceOffer, SourceProgress, SourceSelection, SourceTransfer } from '@kamin/bridge-contracts/extension-source'

const bridge = vi.hoisted(() => {
  const listeners = new Set<(at: SourceProgress) => void>()
  return {
    getSources: vi.fn(async () => [{ id: 'claude', name: 'Claude Code', folder: '~/.claude' }]),
    listSource: vi.fn<() => Promise<SourceList>>(),
    takeFromSource: vi.fn<(source: string, keys: string[], selection: SourceSelection) => Promise<SourceTransfer>>(),
    getSourceOffer: vi.fn<() => Promise<SourceOffer>>(),
    putOffSource: vi.fn(async () => {}),
    progress: (at: SourceProgress) => { for (const listener of listeners) listener(at) },
    onSourceProgress: (listener: (at: SourceProgress) => void) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }
})
const showToast = vi.hoisted(() => vi.fn())
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))
vi.mock('../../../signals/toasts', () => ({ showToast }))

import { SourcesPanel } from './SourcesPanel'
import { SourceOfferModal } from './SourceOfferModal'
import { SourceLeftNotice } from './SourceLeftNotice'
import { hasToken, initializing, onePage } from '../../../signals/ui'

const skill = (name: string, state: SourceItem['state'] = 'new'): SourceItem => ({ key: `skill/${name}`, kind: 'skill', name, state })
const listOf = (...items: SourceItem[]): SourceList => ({ source: 'claude', items, unreadable: [] })
const at: SourceProgress = { source: 'claude', done: 1, total: 2, name: 'b' }

Element.prototype.scrollIntoView = () => {}
const root = document.createElement('div')
const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
async function waitForProgress() {
  await act(async () => { await vi.advanceTimersByTimeAsync(399) })
  expect(course()).toBeUndefined()
  await act(async () => { await vi.advanceTimersByTimeAsync(1) })
}
const show = async (page: preact.JSX.Element) => { await act(() => render(page, root)); await settle() }
const button = (name: string) => [...root.querySelectorAll('button')].find(({ textContent }) => textContent!.trim() === name)!
const click = async (name: string) => { await act(() => button(name).click()); await settle() }
const operation = () => bridge.takeFromSource.mock.calls.at(-1)?.[2].operation
const say = async (progress: SourceProgress) => {
  await act(() => bridge.progress({ operation: operation(), ...progress }))
  await settle()
}
const course = () => root.querySelector('[role=progressbar]')?.textContent

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
  vi.clearAllMocks()
  bridge.takeFromSource.mockReturnValue(new Promise(() => {}))
  hasToken.value = true
  initializing.value = false
})
afterEach(() => { render(null, root); root.remove(); onePage.value = undefined; vi.useRealTimers() })

it('goes on when its window is closed, is told of at its end, and is not asked about again', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2, list: listOf(skill('a'), skill('b')) })
  await show(<SourceOfferModal />)
  await click('Bring 2 items')
  await say(at)
  await waitForProgress()
  expect(course()).toBe('1 of 2 · b')
  await click('Close')
  expect(root.textContent).toBe('')
  expect(bridge.putOffSource).not.toHaveBeenCalled()
  await say({ ...at, done: 2 })
  expect([root.textContent, showToast.mock.calls.length]).toEqual(['', 0])
  await say({ ...at, done: 2, result: { brought: ['skill/a', 'skill/b'], failed: [] } })
  expect(showToast.mock.calls).toEqual([[{ type: 'success', title: '2 items brought: they work here now' }]])
  expect(root.textContent).toBe('')
})

it('is seen by a page opened during it, which cannot begin a second one', async () => {
  bridge.listSource.mockResolvedValue({ ...listOf(skill('a'), skill('b')), running: at })
  await show(<SourcesPanel />)
  await waitForProgress()
  expect(course()).toBe('1 of 2 · b')
  expect([button('Bring'), button('Select all 2')]).toEqual([undefined, undefined])
  bridge.listSource.mockResolvedValue(listOf(skill('a', 'same'), skill('b', 'same')))
  await say({ ...at, done: 2, result: { brought: ['skill/a', 'skill/b'], failed: [] } })
  expect(course()).toBeUndefined()
  expect(root.textContent).toContain('2 items brought into KBridge.')
})

it('is not asked about while it runs', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 0, running: at })
  await show(<SourceOfferModal />)
  expect(root.textContent).toBe('')
})

it('believes the folder and not a lost answer', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2, list: listOf(skill('a'), skill('b')) })
  bridge.takeFromSource.mockRejectedValue(new Error('KBridge did not answer in time'))
  bridge.listSource.mockImplementation(async () => ({ ...listOf(skill('a'), skill('b')), running: { ...at, operation: operation() } }))
  await show(<SourceOfferModal />)
  await click('Bring 2 items')
  await waitForProgress()
  expect(course()).toBe('1 of 2 · b')
  expect(root.textContent).not.toContain('not brought')
  bridge.listSource.mockResolvedValue(listOf(skill('a', 'same'), skill('b', 'same')))
  await say({ ...at, done: 2, result: { brought: ['skill/a', 'skill/b'], failed: [] } })
  expect(root.textContent).toContain('2 items were copied to KBridge.')

  // The end was missed as well: only what is not here is called not brought.
  await show(<SourceOfferModal key="again" />)
  bridge.listSource.mockResolvedValue(listOf(skill('a', 'same'), skill('b')))
  await click('Bring 2 items')
  expect(root.querySelector('[role=status]')!.textContent).toBe('1 item not brought.b KBridge did not answer in timeRetry')
})
it('keeps saying in Settings what was put off, and opens the choice there', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2 })
  bridge.listSource.mockResolvedValue(listOf(skill('guard'), skill('review')))
  await show(<SourceLeftNotice />)
  expect(root.textContent).toContain('2 items from Claude Code are not in KBridge')
  await click('Choose items…')
  expect(root.querySelector('[role=dialog]')).not.toBeNull()
  bridge.getSourceOffer.mockResolvedValue({ left: 0 })
  await show(<SourceLeftNotice key="again" />)
  expect(root.textContent).toBe('')
})

it('shows the result while the directory is still being read after a transfer', async () => {
  bridge.listSource.mockResolvedValueOnce(listOf(skill('a'))).mockReturnValueOnce(new Promise(() => {}))
  bridge.takeFromSource.mockResolvedValueOnce({ brought: ['skill/a'], failed: [] })
  await show(<SourcesPanel />)
  await click('Select all 1')
  await click('Bring 1 item')
  expect(bridge.listSource).toHaveBeenCalledTimes(2)
  expect(course()).toBeUndefined()
  expect(root.textContent).toContain('1 item brought into KBridge.')
})


it('shows ongoing work in the chosen Zen chat after the quiet interval and removes it on return', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 0, running: at })
  onePage.value = { front: true, name: 'Harbour' }
  await show(<SourceOfferModal />)
  await waitForProgress()
  expect(course()).toBe('1 of 2 · b')
  await act(() => { onePage.value = undefined })
  expect(course()).toBeUndefined()
})

it('does not flash a waiting sign while opening Sources', async () => {
  bridge.listSource.mockReturnValueOnce(new Promise(() => {}))
  await show(<SourcesPanel />)
  expect(root.querySelector('[role=status], .fa-spin')).toBeNull()
})

it('does not finish an offer for alpha and beta with a transfer of gamma', async () => {
  bridge.getSourceOffer.mockResolvedValue({ left: 2, list: listOf(skill('alpha'), skill('beta')) })
  await show(<SourceOfferModal />)
  await say({ ...at, operation: 'other', result: { brought: ['skill/gamma'], failed: [] } })
  expect(button('Bring 2 items')).toBeDefined()
  expect(button('Done')).toBeUndefined()
})

it('accepts Retry after the matching terminal event even while the invoke is unresolved', async () => {
  const list = { ...listOf(skill('a')), revisions: { 'skill/a': 'seen' } }
  bridge.getSourceOffer.mockResolvedValue({ left: 1, list })
  bridge.listSource.mockResolvedValue({ ...list, revisions: { 'skill/a': 'replacement' } })
  await show(<SourceOfferModal />)
  await click('Bring 1 item')
  const first = operation()
  await say({ ...at, result: { brought: [], failed: [{ key: 'skill/a', name: 'a', error: 'busy' }] } })
  await click('Retry')
  expect(bridge.takeFromSource).toHaveBeenCalledTimes(2)
  expect(operation()).not.toBe(first)
  expect(bridge.takeFromSource.mock.calls[1]?.[2]?.revisions).toEqual(list.revisions)
  await say({ ...at, operation: first, result: { brought: ['skill/a'], failed: [] } })
  expect(button('Done')).toBeUndefined()
})
