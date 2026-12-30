import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const items = vi.hoisted(() => [] as { text: string; shown: boolean }[])
vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1 },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: vi.fn() },
  window: {
    createStatusBarItem: () => {
      const item = { text: '', shown: false, show() { item.shown = true }, dispose() { item.shown = false } }
      items.push(item)
      return item
    },
  },
}))
import { transferStatusBar } from './transfer-status-bar'

beforeEach(() => { vi.useFakeTimers(); items.length = 0 })
afterEach(() => { vi.useRealTimers() })

it('does not flash for short transfers or after disposal', () => {
  const bar = transferStatusBar()
  const at = { source: 'claude' as const, done: 0, total: 1, name: '' }
  bar.show(at)
  vi.advanceTimersByTime(399)
  bar.show({ ...at, result: { brought: [], failed: [] } })
  vi.advanceTimersByTime(400)
  bar.show(at)
  bar.dispose()
  vi.advanceTimersByTime(400)
  expect(items).toEqual([])
})

it('says how far a transfer is until it has ended, and starts anew for the next', () => {
  const bar = transferStatusBar()
  expect(items).toEqual([])
  bar.show({ source: 'claude', done: 0, total: 54, name: '' })
  vi.advanceTimersByTime(399)
  expect(items).toEqual([])
  bar.show({ source: 'claude', done: 3, total: 54, name: 'shop', part: 0.4 })
  vi.advanceTimersByTime(1)
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ shown: true, text: '$(cloud-download) Bringing your things: 3 of 54' })
  bar.show({ source: 'claude', done: 54, total: 54, name: '', result: { brought: [], failed: [] } })
  expect(items[0]!.shown).toBe(false)
  bar.show({ source: 'claude', done: 0, total: 1, name: '' })
  vi.advanceTimersByTime(400)
  bar.dispose()
  expect(items.map(({ shown }) => shown)).toEqual([false, false])
})
