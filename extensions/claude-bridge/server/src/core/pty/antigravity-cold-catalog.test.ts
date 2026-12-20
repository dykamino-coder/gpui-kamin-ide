import './antigravity-test-env.test-support'
import { start, exited } from './antigravity-test-driver.test-support'
import { expect, it, vi } from 'vitest'
import * as catalog from './antigravity-catalog'

it('starts the selected CLI before a cold catalog arrives and recognizes its already drawn prompt', async () => {
  const requested = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const load = catalog.loadAntigravityModels
  const delayed = vi.spyOn(catalog, 'loadAntigravityModels').mockImplementation(async () => {
    requested.resolve()
    await release.promise
    return load()
  })
  const launching = start({ model: 'fake-pro-high', prompt: false })
  try {
    await Promise.race([requested.promise, launching])
    const cli = await Promise.race([
      launching,
      new Promise<null>((resolve) => {
        const timeout = setTimeout(() => resolve(null), 3000)
        void launching.then(
          () => clearTimeout(timeout),
          () => clearTimeout(timeout),
        )
      }),
    ])
    if (!cli) throw new Error('launch waited for the catalog')
    await expect.poll(cli.output, { timeout: 10000 }).toContain('? for shortcuts')
    expect(cli.session.model).toBe('fake-pro-high')
    expect(catalog.cachedAntigravityModels()).toBeNull()
    const { submitTextToSession } = await import('./session-io')
    const write = vi.spyOn(cli.session.pty, 'write')
    submitTextToSession(cli.session, 'first text')
    await expect.poll(() => cli.session.mcpInitialized, { timeout: 10000 }).toBe(true)
    expect(write.mock.calls.flat().join('')).not.toContain('first text')
  } finally {
    delayed.mockRestore()
    release.resolve()
    await launching
  }
  const cli = await launching
  await expect.poll(cli.output, { timeout: 15000 }).toContain('turn-end')
  expect(cli.session.effort).toBe('high')
}, 40000)

it('does not publish a delayed quota to the replacement engine on the same socket', async () => {
  const usage = await import('./antigravity-usage')
  const load = usage.loadAntigravityUsage
  const release = Promise.withResolvers<void>()
  const pending = vi.spyOn(usage, 'loadAntigravityUsage').mockImplementation(async () => {
    const result = await load()
    await release.promise
    return result
  })
  const cli = await start()
  await expect.poll(() => usage.lastAntigravityBuckets(), { timeout: 15000 }).toBeDefined()
  const exit = exited(cli.session)
  cli.session.isRestarting = true
  cli.session.pty.kill()
  await exit
  // Simulate the handoff where the host suppresses normal exit handling.
  try {
    expect(cli.session.state).toBe('running')
    const before = cli.messages.length
    release.resolve()
    await Promise.all(pending.mock.results.map((r) => r.value))
    await new Promise((resolve) => setImmediate(resolve))
    expect(cli.messages.slice(before).some((message) => message.type === 'session:usage')).toBe(false)
  } finally {
    cli.session.state = 'exited'
  }
}, 40000)
