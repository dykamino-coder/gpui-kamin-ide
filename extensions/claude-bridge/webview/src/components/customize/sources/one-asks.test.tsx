// @vitest-environment jsdom
import { vscodeApi } from '../../../lib/webview-api'
// Every chat has its page. What concerns the whole program is asked in one of them.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SourceOffer } from '@kamin/bridge-contracts/extension-source'
import { postsFor } from '@kamin/bridge-contracts/message-parts'

const skill = (name: string) => ({ key: `skill/${name}`, kind: 'skill' as const, name, state: 'new' as const })
const offer: SourceOffer = { left: 2, list: { source: 'claude', items: [skill('a'), skill('b')], unreadable: [] } }
const bridge = vi.hoisted(() => ({
  getSources: vi.fn(), getSourceOffer: vi.fn(), takeFromSource: vi.fn(), listSource: vi.fn(),
  putOffSource: vi.fn(async () => {}), onSourceProgress: () => () => {},
}))
vi.mock('../../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { SourceOfferModal } from './SourceOfferModal'
import { hasToken, initializing, onePage } from '../../../signals/ui'

Element.prototype.scrollIntoView = () => {}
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
  expect(root.textContent).toContain('Bring 2 items')
})

it('goes with the chosen chat, keeps what is selected, and is gone once another page has the answer', async () => {
  await act(() => { initializing.value = false })
  await chosen(true)
  await press(/^Choose/)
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
  await press(/^Bring/)
  await chosen(false)
  expect(root.querySelector('[role=dialog]')).not.toBeNull()
  await act(async () => { done({ brought: ['skill/a', 'skill/b'], failed: [] }) })
  await settle()
  expect(root.textContent).toContain('2 items were copied to KBridge.')
  await press(/^(Done|Close)$/)
  expect(root.textContent).toBe('')
})

it('keeps the local dialog out of the tree until the shell declines a request', async () => {
  const sent = vi.spyOn(vscodeApi, 'postMessage')
  document.documentElement.dataset.programQuestions = ''
  try {
    await act(() => { initializing.value = false })
    await chosen(true)
    expect(root.querySelector('[role=dialog]')).toBeNull()
    const frame = sent.mock.calls.map(([value]) => value as { programQuestion?: unknown; ticket: string }).find(item => item.programQuestion)
    expect(frame?.programQuestion).toEqual({ kind: 'source', id: 'claude', requested: false })
    const reply = { ticket: frame!.ticket, questionEnd: 'local' }
    const posts = postsFor({ kind: 'event', channel: 'program:question-end', args: [reply] }, 32)
    expect(posts.length).toBeGreaterThan(1)
    const last = posts.pop()
    await act(() => { for (const data of posts) window.dispatchEvent(new MessageEvent('message', { data })) })
    expect(root.querySelector('[role=dialog]')).toBeNull()
    await act(() => { window.dispatchEvent(new MessageEvent('message', { data: last })) })
    await settle()
    expect(root.textContent).toContain('Bring 2 items')
  } finally {
    delete document.documentElement.dataset.programQuestions
    sent.mockRestore()
  }
})
