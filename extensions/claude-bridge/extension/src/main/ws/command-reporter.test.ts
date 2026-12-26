import { expect, it, vi } from 'vitest'
import { CommandReporter } from '@kamin/bridge-client/host/command-reporter'

it('coalesces output changes and sends one final empty transition with no idle timer', async () => {
  const timer = vi.spyOn(globalThis, 'setTimeout')
  const interval = vi.spyOn(globalThis, 'setInterval')
  let calls = [{ id: 'r', output: '' }]
  const snapshot = vi.fn(() => ({ calls, shells: [] }))
  const send = vi.fn()
  const reporter = new CommandReporter(() => 's', snapshot, send)
  for (let i = 0; i < 1000; i++) reporter.changed()
  expect(snapshot).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(snapshot).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
  calls = []
  reporter.changed()
  await Promise.resolve()
  reporter.changed()
  await Promise.resolve()
  expect(send).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenLastCalledWith({ calls: [], shells: [] })
  expect(timer).not.toHaveBeenCalled()
  expect(interval).not.toHaveBeenCalled()
  vi.restoreAllMocks()
})

it('does not build snapshots while detached or after disposal, including queued work', async () => {
  let session: string | undefined
  const snapshot = vi.fn(() => ({ calls: [], shells: [] }))
  const reporter = new CommandReporter(() => session, snapshot, vi.fn())
  reporter.changed()
  reporter.report(true)
  session = 's'
  reporter.changed()
  session = undefined
  await Promise.resolve()
  expect(snapshot).not.toHaveBeenCalled()
})
