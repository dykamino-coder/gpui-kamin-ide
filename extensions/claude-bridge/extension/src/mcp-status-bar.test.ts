import { expect, it, onTestFinished, vi } from 'vitest'

const items = vi.hoisted(() => [] as { text: string; shown: boolean }[])
vi.mock('vscode', () => ({
  StatusBarAlignment: { Left: 1 },
  commands: { registerCommand: () => ({ dispose() {} }), executeCommand: vi.fn() },
  window: {
    createStatusBarItem: () => {
      const item = { text: '', shown: false, show() { item.shown = true }, hide() { item.shown = false }, dispose() {} }
      items.push(item)
      return item
    },
  },
}))
import { installMcpStatusBar } from './mcp-status-bar'

it('follows the connectors by their changes, without a timer', () => {
  vi.useFakeTimers()
  onTestFinished(() => { vi.useRealTimers() })
  const listeners = new Set<() => void>()
  let servers: { status: string; enabled: boolean }[] = []
  const getServers = vi.fn(() => servers as never)
  const bar = installMcpStatusBar({
    getServers,
    onDidChangeServers: (listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  })
  expect(getServers).toHaveBeenCalledTimes(1)
  getServers.mockClear()
  vi.advanceTimersByTime(30_000)
  expect(getServers).not.toHaveBeenCalled()
  const [connected, failed] = items
  expect([connected!.shown, failed!.shown]).toEqual([false, false])

  const change = (...status: string[]) => {
    servers = status.map((state) => ({ status: state, enabled: true }))
    for (const listener of listeners) listener()
  }
  change('connecting', 'connected')
  expect(connected).toMatchObject({ shown: true, text: '$(sync~spin) 1/2' })
  change('error', 'connected')
  expect(connected!.text).toBe('$(plug) 1')
  expect(failed).toMatchObject({ shown: true, text: '$(error) 1' })
  change('connected', 'connected')
  expect(failed!.shown).toBe(false)

  expect(vi.getTimerCount()).toBe(0)
  expect(getServers).toHaveBeenCalledTimes(3)
  getServers.mockClear()
  vi.advanceTimersByTime(30_000)
  expect(getServers).not.toHaveBeenCalled()

  bar.dispose()
  expect(listeners.size).toBe(0)
  change('error')
  expect(getServers).not.toHaveBeenCalled()
})
