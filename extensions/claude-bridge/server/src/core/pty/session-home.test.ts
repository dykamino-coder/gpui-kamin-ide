import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { removeSessionHome } from '../../../test-support/session-home'

const fake = vi.hoisted(() => ({ rm: vi.fn(), stop: vi.fn(), now: 0 }))
vi.mock('node:fs/promises', () => ({ rm: fake.rm }))
vi.mock('../../../test-support/fake-relays', () => ({ stopRecordedRelays: fake.stop }))
vi.mock('node:timers/promises', () => ({
  setTimeout: async (ms: number) => {
    fake.now += ms
  },
}))
const home = path.resolve(tmpdir(), 'codex-e2e-Xz1234')

afterEach(() => {
  vi.restoreAllMocks()
  fake.rm.mockReset()
  fake.stop.mockReset()
  fake.now = 0
})

it('only removes a temporary engine fixture directly under the temporary directory', async () => {
  for (const other of [tmpdir(), path.join(home, 'switch-e2e-Yz1234'), home + '-saved']) {
    await expect(removeSessionHome(other)).rejects.toThrow('Unexpected session fixture')
  }
  expect(fake.rm).not.toHaveBeenCalled()
  expect(fake.stop).not.toHaveBeenCalled()
})

it('shares a bounded retry budget across changing lock errors', async () => {
  vi.spyOn(performance, 'now').mockImplementation(() => fake.now)
  fake.rm.mockRejectedValueOnce({ code: 'EBUSY' }).mockRejectedValue({ code: 'ENOTEMPTY' })
  await expect(removeSessionHome(home)).rejects.toMatchObject({ code: 'ENOTEMPTY' })
  expect(fake.now).toBeGreaterThan(3500)
  expect(fake.now).toBeLessThanOrEqual(4000)
})

it('allows a released handle and surfaces unrelated errors immediately', async () => {
  fake.rm.mockRejectedValueOnce({ code: 'EPERM' }).mockResolvedValueOnce(undefined).mockRejectedValue({ code: 'EIO' })
  await removeSessionHome(home)
  await expect(removeSessionHome(home)).rejects.toMatchObject({ code: 'EIO' })
  expect(fake.rm).toHaveBeenCalledTimes(3)
  expect(fake.rm).toHaveBeenCalledWith(home, { recursive: true, force: true })
  expect(fake.stop).toHaveBeenCalledWith(home)
  expect(fake.stop.mock.invocationCallOrder[0]).toBeLessThan(fake.rm.mock.invocationCallOrder[0]!)
})

it('keeps the PID ledger if a recorded child cannot be stopped', async () => {
  fake.stop.mockRejectedValue({ code: 'EPERM' })
  await expect(removeSessionHome(home)).rejects.toMatchObject({ code: 'EPERM' })
  expect(fake.rm).not.toHaveBeenCalled()
})
