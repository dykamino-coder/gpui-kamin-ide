// A chat is drawn while it is the active one or has a page of its own on screen:
// only then does its connection feed the pages.
import { expect, it, vi } from 'vitest'
vi.mock('@kaminide/host-compat', () => ({}))

import { OpenTabs } from './open-tabs'
import type { Tab } from './tab'

function chats(...ids: string[]) {
  const open = new OpenTabs({} as never)
  const muted = new Map<string, boolean>()
  for (const id of ids) open.byId.set(id, { id, connection: { setRendererMuted: (off: boolean) => muted.set(id, off) } } as unknown as Tab)
  return { open, muted, tab: (id: string) => open.byId.get(id)! }
}

it('keeps a chat with a page of its own fed when another becomes the active one', () => {
  const { open, muted, tab } = chats('a', 'b')
  open.show(tab('a'))
  open.showBeside('a', true)
  open.show(tab('b'))
  expect([...muted]).toEqual([['a', false], ['b', false]])
  open.showBeside('a', false)
  expect(muted.get('a')).toBe(true)
  expect(open.isDrawn('a')).toBe(false)
})

it('feeds a chat from the moment its page is on screen, and says nothing twice', () => {
  const { open, muted, tab } = chats('a', 'b')
  open.show(tab('a'))
  open.showBeside('b', true)
  expect(muted.get('b')).toBe(false)
  muted.clear()
  open.showBeside('b', true)
  open.showBeside('a', true)
  open.showBeside('a', false)
  expect(muted.size).toBe(0)
  expect(open.isBeside('b')).toBe(true)
})