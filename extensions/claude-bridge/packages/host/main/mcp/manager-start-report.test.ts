import { cacheTools, pluginConnector, quietManager } from './quiet-manager.test-support'
import { beforeEach, expect, it, vi } from 'vitest'

// 1.0.188 live round, #1919 (2a): a working plugin server with cached tools is
// started at its first call, not at startup. Its start report must not say it
// failed: the model was told "could not start its process: not started" and
// did not look for its tools.
const lazy = pluginConnector('lazy', 'never-spawn')

import { discoverPluginConfigs } from './discovery'
import { connectStdio } from './transports/stdio'

beforeEach(() => {
  cacheTools(lazy, { name: 'echo', description: 'cached echo', inputSchema: { type: 'object', properties: {} } })
})

it('reports a server held for its first call as not failed, with its cached tools', async () => {
  vi.mocked(discoverPluginConfigs).mockResolvedValue([{ ...lazy }])
  const instance = quietManager()
  await instance.initAll()
  expect(connectStdio).not.toHaveBeenCalled()
  const [server] = instance.getServers()
  expect(server!.start).toEqual({ id: 'lazy', name: 'lazy', stage: 'spawn', ok: true, tools: 1 })
  expect(server!.start).not.toHaveProperty('reason')
})

it('does not report a cold server as failed before its connect has begun', async () => {
  const cold = { ...lazy, id: 'cold', name: 'cold', command: 'cold-spawn' }
  let release: () => void = () => {}
  vi.mocked(connectStdio).mockImplementation(() => new Promise<void>((resolve) => (release = resolve)))
  vi.mocked(discoverPluginConfigs).mockResolvedValue([cold])
  const instance = quietManager()
  // Before initAll reaches it the server is known and not started yet.
  const starting = instance.initAll()
  for (const server of instance.getServers()) expect(server.start?.ok).toBe(true)
  await vi.waitFor(() => expect(connectStdio).toHaveBeenCalled())
  release()
  await starting
})
