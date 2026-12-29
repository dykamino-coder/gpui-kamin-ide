import { afterEach, beforeEach, expect, it, vi } from 'vitest'

// A page outlives the process that feeds it: a restarted host counts its switches,
// lists and tabs from the start, so its frames need an order of their own.

beforeEach(() => { vi.useFakeTimers(); vi.resetModules() })
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs() })

const start = async () => {
  const { OpenTabs } = await import('./tabs/open-tabs')
  const sent: unknown[][] = []
  const tabs = new OpenTabs({ isDestroyed: () => false, webContents: { send: (...frame: unknown[]) => { sent.push(frame) } } } as never)
  tabs.tellSwitched('a')
  tabs.tellListChanged()
  return { order: sent.map((frame) => frame.at(-1)), snapshot: tabs.snapshot().generation }
}

it('orders a restarted host that nothing supervises after the one before it', async () => {
  vi.stubEnv('KAMIN_EXTHOST_GENERATION', undefined)
  const old = await start()
  vi.advanceTimersByTime(1000)
  vi.resetModules()
  const restarted = await start()
  expect(restarted.snapshot).toBeGreaterThan(old.snapshot)
  expect(restarted.order).toEqual([restarted.snapshot, restarted.snapshot])
})

it('takes the count of its supervisor in KaminIDE', async () => {
  vi.stubEnv('KAMIN_EXTHOST_GENERATION', '3')
  expect(await start()).toEqual({ order: [3, 3], snapshot: 3 })
})
