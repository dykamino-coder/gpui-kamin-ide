import { expect, it, vi } from 'vitest'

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

it('says how far a transfer is until it has ended, and starts anew for the next', () => {
  const bar = transferStatusBar()
  expect(items).toEqual([])
  bar.show({ source: 'claude', done: 0, total: 54, name: '' })
  bar.show({ source: 'claude', done: 3, total: 54, name: 'shop', part: 0.4 })
  expect(items).toHaveLength(1)
  expect(items[0]).toMatchObject({ shown: true, text: '$(cloud-download) Bringing your things: 3 of 54' })
  bar.show({ source: 'claude', done: 54, total: 54, name: '', result: { brought: [], failed: [] } })
  expect(items[0]!.shown).toBe(false)
  bar.show({ source: 'claude', done: 0, total: 1, name: '' })
  bar.dispose()
  expect(items.map(({ shown }) => shown)).toEqual([false, false])
})