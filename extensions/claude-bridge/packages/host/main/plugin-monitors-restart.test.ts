import { expect, it, vi } from 'vitest'
import { startMonitorsForTab, stopMonitorsForTab } from './plugin-monitors'

vi.mock('./plugins/enabled', () => ({ listEnabledInstalledPlugins: async () => [] }))
vi.mock('./plugins/monitors/page', () => ({ broadcast: vi.fn() }))

it('does not retain the results of earlier stops across immediate restarts', async () => {
  const id = 'restarting'
  await startMonitorsForTab(id)
  // Observe the resolved value carried into the next stop on the same tab.
  let carried: unknown
  for (let i = 0; i < 1000; i++) {
    const all = vi.spyOn(Promise, 'all')
    const stop = stopMonitorsForTab(id)
    const prior = all.mock.calls[0]?.[0] as unknown[] | undefined
    all.mockRestore()
    const next = startMonitorsForTab(id)
    await stop
    await next
    carried = await prior?.[0]
  }
  await stopMonitorsForTab(id)
  let depth = 0
  while (Array.isArray(carried)) {
    depth++
    carried = carried[0]
  }
  expect(depth).toBe(0)
})
