import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { endProcessTree } from '../process-tree'

const proc = vi.hoisted(() => ({ readdir: vi.fn(), readFile: vi.fn(), readlink: vi.fn() }))
vi.mock('node:fs/promises', () => proc)

const stat = (pid: number, state: string, group: number, threads = 1) =>
  `${pid} (name ) with\nspaces) ${state} 1 ${group} ${'0 '.repeat(14)}${threads} 0 0`
const rows = new Map<string, string>()
async function stop(deadlineMs = 150) {
  const pending = endProcessTree({ pid: 91, exitCode: 0 }, { deadlineMs })
  await vi.runAllTimersAsync()
  return pending
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  rows.clear()
  rows.set('1', stat(1, 'R', 1))
  rows.set('92', stat(92, 'Z', 91))
  proc.readdir.mockImplementation(async () => [...rows.keys(), 'self'])
  proc.readlink.mockResolvedValue('1')
  proc.readFile.mockImplementation(async (file: string) =>
    file.endsWith('/mounts') ? 'proc /proc proc rw,nosuid,nodev 0 0' : rows.get(file.split('/')[2]!),
  )
  const host = Object.create(process)
  Object.defineProperties(host, {
    platform: { value: 'linux' },
    pid: { value: 1 },
    kill: { value: vi.fn(() => true) },
  })
  vi.stubGlobal('process', host)
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('confirms an exited group whose only remaining member is an adopted zombie', async () => {
  expect(await stop()).toEqual({ tree: true, via: 'tree' })
})

it.each(['S', 'D', 'R', 'T'])('never reports a live %s sibling as ended', async (state) => {
  rows.set('93', stat(93, state, 91))
  expect((await stop()).tree).toBe(false)
})

it('requires evidence of this group and rejects a zombie leader with live threads', async () => {
  rows.set('92', stat(92, 'Z', 91, 2))
  expect((await stop()).tree).toBe(false)
  rows.set('92', stat(92, 'Z', 191))
  expect((await stop()).tree).toBe(false)
})

it('fails closed on missing, incomplete or restricted procfs', async () => {
  proc.readlink.mockResolvedValue('500')
  expect((await stop()).tree).toBe(false)
  proc.readlink.mockResolvedValue('1')
  proc.readFile.mockResolvedValueOnce('proc /proc proc rw,hidepid=2 0 0')
  expect((await stop()).tree).toBe(false)
  rows.set('93', 'invalid')
  expect((await stop()).tree).toBe(false)
  proc.readdir.mockRejectedValue(new Error('unavailable'))
  expect((await stop()).tree).toBe(false)
})

it('does not confirm a group while the observed PID list changes', async () => {
  proc.readdir.mockResolvedValueOnce(['1', '92']).mockResolvedValueOnce(['1', '92', '93'])
  expect((await stop()).tree).toBe(false)
})

it('does no procfs work after a normal exit or on a short deadline', async () => {
  vi.mocked(process.kill)
    .mockReturnValueOnce(true)
    .mockImplementation(() => {
      throw Object.assign(new Error(), { code: 'ESRCH' })
    })
  expect((await stop()).tree).toBe(true)
  vi.mocked(process.kill).mockReturnValue(true)
  expect((await stop(5)).tree).toBe(false)
  expect(proc.readdir).not.toHaveBeenCalled()
})
