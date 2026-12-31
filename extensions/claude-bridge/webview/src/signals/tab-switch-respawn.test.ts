import { beforeEach, describe, expect, it, vi } from 'vitest'

beforeEach(() => vi.resetModules())
describe('BR-04 switches across child generations in a retained frame', () => {
  it('accepts a reset sequence from the new child and rejects delayed dead-child switches', async () => {
    const { activeTabId, applyTabSwitch, switchTabLocal } = await import('./tabs')
    expect(applyTabSwitch('old', 91, 4)).toBe(true)
    switchTabLocal('stale-intent')
    expect(applyTabSwitch('restored', 1, 5)).toBe(true)
    expect(activeTabId.value).toBe('restored')
    expect(applyTabSwitch('dead', 92, 4)).toBe(false)
    expect(applyTabSwitch('dead-legacy', 100)).toBe(false)
    expect(activeTabId.value).toBe('restored')
    expect(applyTabSwitch('next', 2, 5)).toBe(true)
    expect(applyTabSwitch('late', 1, 5)).toBe(false)
  })
})

it('keeps a click until its own answer, then follows a second browser on the same workspace', async () => {
  const { activeTabId, applyTabSwitch, selectChatTab } = await import('./tabs')
  const switchTab = vi.fn()
  applyTabSwitch('a', 1, 2)
  selectChatTab({ switchTab }, 'b')
  const request = switchTab.mock.calls[0][1]
  expect(applyTabSwitch('c', 2, 2, { request: 'other-window' })).toBe(false)
  expect(activeTabId.value).toBe('b')
  expect(applyTabSwitch('a', 3, 2, { request })).toBe(true) // b was closed meanwhile
  expect(applyTabSwitch('c', 4, 2, { request: 'another-click' })).toBe(true)
  expect(activeTabId.value).toBe('c')
})

it('a click with no unique record releases the preview before its real switch', async () => {
  const { activeTabId, applyTabSwitch, previewChat, tabs } = await import('./tabs')
  tabs.value = ['a','b','b'].map((chatKey, i) => ({ id: String(i), chatKey }) as never)
  applyTabSwitch('1', 4, 3)
  previewChat('a','one', 7)
  previewChat('b','two', 8)
  expect(applyTabSwitch('2', 5, 3)).toBe(true)
  expect(activeTabId.value).toBe('2')
})

it('a refusal restores the shown tab and an already answered preview cannot arrive late', async () => {
  const { activeTabId, applyTabSwitch, previewChat, tabs, pendingPick } = await import('./tabs')
  tabs.value = [{ id: 'a', chatKey: 'first' }, { id: 'b', chatKey: 'second' }] as never
  applyTabSwitch('a', 1, 3)
  previewChat('second','session-b',2)
  previewChat(null,null,2)
  expect(activeTabId.value).toBe('a')
  applyTabSwitch('a', 2, 3, { choice: 3 })
  previewChat('second','session-b',2)
  expect(activeTabId.value).toBe('a')
  expect(pendingPick.value).toBeNull()
})

it('accepts the choice made in Zen over a preview, but never over a still newer click', async () => {
  const { activeTabId, applyTabSwitch, previewChat, tabs, pendingPick } = await import('./tabs')
  tabs.value = ['a', 'b', 'c', 'd'].map(id => ({ id, chatKey: id }) as never)
  applyTabSwitch('a', 41, 2, { choice: 3 })
  previewChat('b', 'native-b', 4)
  expect(activeTabId.peek()).toBe('b')
  expect(applyTabSwitch('c', 43, 2, { choice: 5 })).toBe(true)
  expect(activeTabId.peek()).toBe('c')
  expect(pendingPick.peek()).toBeNull()
  previewChat('b', 'native-b', 6)
  previewChat('d', 'native-d', 8)
  expect(applyTabSwitch('c', 45, 2, { choice: 7 })).toBe(false)
  expect(activeTabId.peek()).toBe('d')
  expect(applyTabSwitch('d', 46, 2, { choice: 8 })).toBe(true)
})

it('settles a hidden preview on creation, without letting that replay outrank another click', async () => {
  const { activeTabId, applyTabSwitch, previewChat, tabs, pendingPick } = await import('./tabs')
  tabs.value = ['a', 'b', 'c', 'd'].map(id => ({ id, chatKey: id }) as never)
  applyTabSwitch('a', 1, 2, { choice: 30 })
  previewChat('b', 'native-b', 31)
  expect(applyTabSwitch('c', 3, 2, { choice: 31 })).toBe(true)
  expect(activeTabId.peek()).toBe('c')
  expect(pendingPick.peek()).toBeNull()
  expect(applyTabSwitch('b', 2, 2, { choice: 31 })).toBe(false)
  previewChat('d', 'native-d', 32)
  expect(applyTabSwitch('c', 3, 2, { choice: 31 })).toBe(false)
  expect(activeTabId.peek()).toBe('d')
  expect(applyTabSwitch(null, 5, 2, { choice: 32 })).toBe(true)
  expect(activeTabId.peek()).toBeNull()
})

it('a refused cold pick restores the confirmed chat even if a warm preview preceded it', async () => {
  const { activeTabId, applyTabSwitch, previewChat, tabs, pendingPick } = await import('./tabs')
  tabs.value = ['a', 'b'].map(id => ({ id, chatKey: id }) as never)
  applyTabSwitch('a', 45, 2)
  previewChat('b', 'native-b', 7)
  previewChat(null, 'native-c', 8)
  expect(pendingPick.peek()).toMatchObject({ choice: 8, tab: null })
  expect(applyTabSwitch('b', 46, 2, { choice: 7 })).toBe(false)
  previewChat(null, null, 8)
  expect(activeTabId.peek()).toBe('a')
  expect(pendingPick.peek()).toBeNull()
  expect(applyTabSwitch('b', 46, 2, { choice: 7 })).toBe(false)
  previewChat('b', 'native-b', 7)
  expect(activeTabId.peek()).toBe('a')
})

it('a failed send cannot strand a preview or discard the earlier click still in flight', async () => {
  const { activeTabId, applyTabSwitch, pendingPick, selectChatTab } = await import('./tabs')
  applyTabSwitch('a', 1, 2)
  selectChatTab({ switchTab: vi.fn() }, 'b')
  const request = pendingPick.peek()?.request
  const disconnected = { switchTab() { throw new Error('offline') } }
  expect(() => selectChatTab(disconnected, 'c')).toThrow('offline')
  expect(activeTabId.value).toBe('b')
  expect(applyTabSwitch('a', 2, 2, { request })).toBe(true)
  expect(applyTabSwitch('d', 3, 2, { request: 'peer' })).toBe(true)
  expect(activeTabId.value).toBe('d')
})
