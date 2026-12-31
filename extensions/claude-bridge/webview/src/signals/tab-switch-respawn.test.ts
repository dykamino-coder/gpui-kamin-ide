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
