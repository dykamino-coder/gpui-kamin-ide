// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { options, render } from 'preact'
import { act } from 'preact/test-utils'
import type { TabInfo } from '@kamin/bridge-contracts/types'
import type { JsonlEntryData } from '../types/jsonl'

const bridge = vi.hoisted(() => new Proxy({} as Record<string, unknown>, {
  get: (made, name: string) => made[name] ??= name.startsWith('on')
    ? () => () => {}
    : async () => name === 'getStartState'
      ? { layout: {}, config: { serverUrl: 'ws://x', token: 't' }, tabs: [], persisted: [], activeTabId: null }
      : /^list|s$/.test(name) ? [] : null,
}))
vi.mock('../hooks/useBridge', () => ({ useBridge: () => bridge }))
import { ChatRoot } from './ChatRoot'
import { appendJsonlEntries } from '../signals/jsonl'
import { activeTabId, tabs } from '../signals/tabs'

const drawn: string[] = []
const hooks = options as unknown as { __r?: (node: { type?: { name?: string } }) => void }
const before = hooks.__r
hooks.__r = (node) => {
  before?.(node)
  drawn.push(node.type?.name ?? '?')
}
afterEach(() => { hooks.__r = before })

const tab = (id: string) => ({ id, label: id, title: id, status: 'connected', conversationId: `c-${id}` }) as unknown as TabInfo
const row = (uuid: string): JsonlEntryData => ({ type: 'user', uuid, message: { role: 'user', content: `says ${uuid}` } })
const settle = () => act(async () => { await new Promise((done) => setTimeout(done, 60)) })

it('draws nothing in the open chat when another chat gets a row', async () => {
  const root = document.body.appendChild(document.createElement('div'))
  const notice = vi.fn(() => <span data-notice>Draft problem</span>)
  await act(async () => { render(<ChatRoot renderAboveInput={notice} />, root) })
  await act(async () => {
    tabs.value = [tab('here'), tab('there')]
    activeTabId.value = 'here'
    appendJsonlEntries('here', [row('h1')])
    appendJsonlEntries('there', [row('t1')])
  })
  await settle()
  await settle()

  drawn.length = 0
  await act(async () => { appendJsonlEntries('there', [row('t2')]) })
  await settle()
  expect(drawn).toEqual([])

  await act(async () => { appendJsonlEntries('here', [row('h2')]) })
  await settle()
  expect(drawn).toContain('JsonlViewer')
  // The closed menus of the input bar have nothing to draw.
  expect(drawn).not.toContain('DropdownOption')
  expect(root.textContent).toContain('says h2')
  const first = notice.mock.results.at(-1)?.value
  expect(first).toBeDefined()
  await act(async () => { activeTabId.value = 'there' })
  await settle()
  expect(notice.mock.results.at(-1)?.value).not.toBe(first)
  expect(root.querySelectorAll('[data-notice]')).toHaveLength(1)
  render(null, root)
}, 20_000)
