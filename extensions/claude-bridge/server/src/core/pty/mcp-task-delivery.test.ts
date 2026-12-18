import { testDirectory } from '../../../test-support/test-directory.mts'
// Real task persistence in a temporary home, synthetic socket; logical clock.
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { PtySession } from '../types/pty'

const mock = vi.hoisted(() => ({ home: '', send: vi.fn(() => true) }))
vi.mock('node:os', async (original) => ({
  default: { ...(await original<typeof import('node:os')>()), homedir: () => mock.home },
}))
vi.mock('./session-io', () => ({ sendToClient: mock.send }))
vi.mock('./mcp-tool-notify', () => ({ notifyTaskChanged: vi.fn() }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
let tasks: typeof import('./mcp-tasks')

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  mock.home = await testDirectory(path.join(os.tmpdir(), 'kamin-mcp-delivery-'))
  tasks = await import('./mcp-tasks')
})
afterAll(async () => {
  vi.useRealTimers()
  if (!path.resolve(mock.home).startsWith(path.resolve(os.tmpdir()) + path.sep + 'kamin-mcp-delivery-'))
    throw new Error('Unexpected test home')
  await fs.rm(mock.home, { recursive: true, force: true })
})

it('backs off a failing task delivery and reports store outages in the service state', async () => {
  const start = Date.parse('2026-12-01T00:00:00Z')
  vi.setSystemTime(start)
  const owner = 'a'.repeat(64)
  const session = { id: 'pty', mcpEndpoint: { id: owner }, ws: { readyState: 1 } } as unknown as PtySession
  tasks.startMcpTaskDelivery(() => [session])
  const task = await tasks.mcpTasks.create(owner, 'Bash', { command: 'synthetic' }, { durable: true })
  const offer = vi.spyOn(tasks.mcpTasks, 'offerLegacy').mockRejectedValue(new Error('synthetic disk failure'))
  const at = async (ms: number) => {
    vi.setSystemTime(start + ms)
    await tasks.drainMcpTasks()
  }

  await at(0)
  expect(offer).toHaveBeenCalledTimes(1)
  expect(tasks.mcpTaskDeliveryHealth()).toEqual({ failingTasks: 1, scanFailures: 0 })
  await at(0)
  await at(999)
  expect(offer).toHaveBeenCalledTimes(1)
  await at(1000)
  expect(offer).toHaveBeenCalledTimes(2)
  await at(2999)
  expect(offer).toHaveBeenCalledTimes(2)
  await at(3000)
  expect(offer).toHaveBeenCalledTimes(3)

  offer.mockRestore()
  await at(7000)
  expect(mock.send).toHaveBeenCalledWith(session.ws, expect.objectContaining({ requestId: task.taskId }))
  expect(tasks.mcpTaskDeliveryHealth()).toEqual({ failingTasks: 0, scanFailures: 0 })

  const scan = vi.spyOn(tasks.mcpTasks, 'working').mockRejectedValue(new Error('synthetic disk failure'))
  await at(8000)
  await at(8000)
  expect(tasks.mcpTaskDeliveryHealth()).toEqual({ failingTasks: 0, scanFailures: 2 })
  scan.mockRestore()
  await at(9000)
  expect(tasks.mcpTaskDeliveryHealth()).toEqual({ failingTasks: 0, scanFailures: 0 })
})

it('does not scan an empty task store on a periodic clock', async () => {
  const scan = vi.spyOn(tasks.mcpTasks, 'working').mockResolvedValue([])
  await tasks.drainMcpTasks()
  scan.mockClear()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(scan).not.toHaveBeenCalled()
  scan.mockRestore()
})

it('waits for a settlement event without re-reading the task on a clock', async () => {
  const task = await tasks.mcpTasks.create('b'.repeat(64), 'Bash', {}, { durable: true })
  const read = vi.spyOn(tasks.mcpTasks, 'get')
  const controller = new AbortController()
  const waiting = tasks.awaitMcpTask(task.owner, task.taskId, 60_000, controller.signal)
  await vi.waitFor(() => expect(read).toHaveResolvedTimes(1))
  await vi.advanceTimersByTimeAsync(30_000)
  expect(read).toHaveBeenCalledTimes(1)
  controller.abort()
  expect((await waiting)?.taskId).toBe(task.taskId)
  read.mockRestore()
})
