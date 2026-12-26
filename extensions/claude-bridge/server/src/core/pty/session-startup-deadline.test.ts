import { expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { core, h, socket } from './session-admission-fixture'

it.each(Array.from({ length: 20 }, (_, i) => i + 1))(
  'expires a hung driver step and returns admission, repeat %i',
  async () => {
    vi.useFakeTimers()
    let enter!: () => void
    let release!: (value: { enabled: boolean }) => void
    const entered = new Promise<void>((resolve) => (enter = resolve))
    h.stream.mockImplementationOnce(() => {
      enter()
      return new Promise((resolve) => (release = resolve))
    })
    let result: unknown
    const starting = core.createSession(socket, 'tester', 'token').then(
      () => (result = 'unexpected start'),
      (error) => (result = error),
    )
    await entered
    try {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(result).toBeInstanceOf(Error)
      expect((result as Error).message).toMatch(/timed out.*retry/i)
      expect(h.spawn).not.toHaveBeenCalled()
      await core.createSession(socket, 'tester', 'next')
      await core.createSession(socket, 'tester', 'other')
      expect(core.sessions.size).toBe(2)
    } finally {
      release({ enabled: false })
      await starting
    }
    expect(h.spawn).toHaveBeenCalledTimes(2)
  },
)

it('cancellation returns a reservation while its sync lock is still blocked', async () => {
  const { withSyncSnapshotLock } = await import('../sync/lock')
  let unlock!: () => void
  let entered!: () => void
  const ready = new Promise<void>((resolve) => (entered = resolve))
  const blocker = withSyncSnapshotLock('blocked', () => {
    entered()
    return new Promise<void>((resolve) => (unlock = resolve))
  })
  await ready
  const controller = new AbortController()
  let settled = false
  const starting = core
    .createSession(socket, 'tester', 'token', { bearerHash: 'blocked' }, controller.signal)
    .catch(() => {
      settled = true
    })
  await vi.waitFor(() => expect(h.settings).toHaveBeenCalled())
  controller.abort()
  try {
    for (let i = 0; i < 50; i++) await Promise.resolve()
    expect(settled).toBe(true)
    await core.createSession(socket, 'tester', 'next')
    await core.createSession(socket, 'tester', 'other')
  } finally {
    unlock()
    await blocker
    await starting
  }
  expect(h.spawn).toHaveBeenCalledTimes(2)
})

it('kills a PTY returned after cancellation before registration', async () => {
  const controller = new AbortController()
  const spawn = h.spawn.getMockImplementation()!
  h.spawn.mockImplementationOnce((...args) => {
    const pty = spawn(...args)
    controller.abort(new Error('cancelled during spawn'))
    return pty
  })
  await expect(core.createSession(socket, 'tester', 'token', {}, controller.signal)).rejects.toThrow()
  const pty = h.spawn.mock.results[0]!.value
  await vi.waitFor(() => expect(pty.kill).toHaveBeenCalledTimes(1))
  expect(core.sessions.size).toBe(0)
  await core.createSession(socket, 'tester', 'next')
  await core.createSession(socket, 'tester', 'other')
})

it('removes a fresh settings directory when pre-PTY configuration fails', async () => {
  h.settings.mockImplementationOnce(() => {
    throw new Error('configuration failed')
  })
  await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow('configuration failed')
  expect(fs.existsSync(path.join(h.root, 'token')) && fs.readdirSync(path.join(h.root, 'token'))).toEqual([])
  expect(h.spawn).not.toHaveBeenCalled()
  await core.createSession(socket, 'tester', 'next')
  await core.createSession(socket, 'tester', 'other')
})

it('returns admission and removes the owner when registration publication fails', async () => {
  h.delivery.mockImplementationOnce(() => {
    throw new Error('MCP delivery unavailable')
  })
  await expect(core.createSession(socket, 'tester', 'token')).rejects.toThrow('MCP delivery unavailable')
  await vi.waitFor(() => expect(core.sessions.size).toBe(0))
  expect(h.spawn.mock.results[0]!.value.kill).toHaveBeenCalled()
  await core.createSession(socket, 'tester', 'next')
  await core.createSession(socket, 'tester', 'other')
})
