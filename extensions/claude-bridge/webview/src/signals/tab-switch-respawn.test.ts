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

  it('follows a restarted workspace host, which counts from the start, after the page connected again', async () => {
    const { activeTabId, applyTabSwitch, restartSwitchOrder } = await import('./tabs')
    expect(applyTabSwitch('a', 12, 0)).toBe(true)
    restartSwitchOrder()
    expect(applyTabSwitch('b', 1, 0)).toBe(true)
    expect(applyTabSwitch('late', 1, 0)).toBe(false)
    expect(activeTabId.value).toBe('b')
  })
})
