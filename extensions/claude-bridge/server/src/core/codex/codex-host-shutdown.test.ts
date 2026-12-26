import { expect, it } from 'vitest'
import { CodexHost } from './codex-host'
import { CodexHostRegistry } from './codex-host-registry'
import { FakeCodexProcess } from './fixtures/fake-process'

it('closes even a host replaced before startup resolves', async () => {
  const registry = new CodexHostRegistry(async () => new CodexHost(new FakeCodexProcess()))
  const pending = registry.acquire('/bridge-home')
  registry.replace('/bridge-home')
  await registry.closeAll()
  expect((await pending).alive).toBe(false)
})

it('rejects late acquisitions during server shutdown while allowing ordinary restarts', async () => {
  const registry = new CodexHostRegistry(async () => new CodexHost(new FakeCodexProcess()))
  await registry.acquire('/bridge-home')
  await registry.closeAll()
  expect((await registry.acquire('/bridge-home')).alive).toBe(true)
  const shutdown = registry.closeAll({ shutdown: true })
  await expect(registry.acquire('/bridge-home')).rejects.toThrow('shutting down')
  await shutdown
  await expect(registry.acquire('/bridge-home')).rejects.toThrow('shutting down')
})
