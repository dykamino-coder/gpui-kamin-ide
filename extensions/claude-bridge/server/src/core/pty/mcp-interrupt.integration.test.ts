import { testDirectory } from '../../../test-support/test-directory.mts'
// INC-2026-0096: a user interrupt must stop the command on the client host.
// Real HTTP handler, real pending-call and task bookkeeping, and the client's
// real foreground shell executor behind a synthetic WS; no CLI, no host profile.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MODERN_MCP, TASK_EXTENSION } from './mcp-modern'

import { createInterruptHost, type Frame, type RunForeground } from '../../../test-support/interrupt-host'
import { createProcessExitObserver } from '../../../test-support/process-exit'
import { REGISTER_CHILD, treeEnv } from '../../../../packages/test-support/tree-kill'

const mock = vi.hoisted(() => ({
  home: '',
  sessions: [] as PtySession[],
  send: vi.fn(),
  call: vi.fn(),
}))
// Keep real shell processes and routing; replace the host WMI dependency only.
vi.mock('node:child_process', async (load) => {
  const real = await load<typeof import('node:child_process')>()
  const { withTreeKillDouble } = await import('../../../../packages/test-support/tree-kill')
  const spawn = withTreeKillDouble(real)
  return { ...real, default: { ...real, spawn }, spawn }
})
vi.mock('node:os', async (original) => ({
  default: { ...(await original<typeof import('node:os')>()), homedir: () => mock.home },
}))
vi.mock('./session-manager', () => ({
  getSession: (id: string) => mock.sessions.find((s) => s.id === id),
  sendMcpCall: mock.call,
}))
vi.mock('./session-ws', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: mock.send, WS_SEND_MAX_BUFFER: 16 * 1024 * 1024 }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))

// Load the real routing graph during collection, after establishing its home.
// A cold import must not race the beforeAll hook's execution watchdog.
mock.home = await testDirectory(path.join(os.tmpdir(), 'kamin-mcp-interrupt-'))
const tasks = await import('./mcp-tasks')
const calls = await import('./session-mcp-call')
const foreground = await import('./mcp-foreground-calls')
const executor = new URL('../../../../packages/host/main/mcp/tools/shell-foreground.ts', import.meta.url).href
const { runForegroundCommand } = (await import(/* @vite-ignore */ executor)) as {
  runForegroundCommand: RunForeground
}
const { handleMcpRequest } = await import('./mcp-http-handler')
const processExits = createProcessExitObserver()
let app: Hono
let session: PtySession

let host: ReturnType<typeof createInterruptHost>
const executorId = '22222222-2222-4222-8222-222222222222'

// Parent plus a child of its own: the kill must take the tree, not one PID.
const LONG = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','process.send("ready");setInterval(()=>{},1000)'],{stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});${REGISTER_CHILD}child.once('message',()=>console.log('pids='+process.pid+','+child.pid));setInterval(()=>{},1000)`
const QUICK = `console.log('next prompt works')`

type Mode = 'task' | 'modern' | 'legacy'
function post(mode: Mode, method: string, params: Record<string, unknown>, id?: number) {
  const capabilities = mode === 'task' ? { extensions: { [TASK_EXTENSION]: {} } } : {}
  const meta = {
    'io.modelcontextprotocol/protocolVersion': MODERN_MCP,
    'io.modelcontextprotocol/clientCapabilities': capabilities,
  }
  return app.request('/mcp/' + session.mcpEndpoint!.id, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + session.mcpEndpoint!.token,
      'Content-Type': 'application/json',
      ...(mode === 'legacy'
        ? {}
        : {
            'MCP-Protocol-Version': MODERN_MCP,
            'Mcp-Method': method,
            ...(method === 'tools/call' ? { 'Mcp-Name': String(params.name) } : {}),
          }),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      ...(id === undefined ? {} : { id }),
      method,
      params: mode === 'legacy' ? params : { ...params, _meta: meta },
    }),
  })
}
function bash(mode: Mode, command: string, id: number) {
  return post(mode, 'tools/call', { name: 'Bash', arguments: { command } }, id)
}
function rpcResult(text: string) {
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  return data.length ? data[data.length - 1].result : JSON.parse(text).result
}
function expectTaskInterruption(result: ReturnType<typeof rpcResult>) {
  if (result.resultType === 'task') {
    expect(result).toMatchObject({ status: 'working', cancelRequested: true })
    expect(result.content[0].text).toContain('stop requested')
  } else {
    // The executor may finish before the interrupted HTTP waiter reads storage.
    // In that ordering the response must contain its factual outcome.
    expect(result).toMatchObject({ resultType: 'complete', isError: true })
    expect(result.content[0].text).toContain('[Command cancelled; termination requested]')
  }
}
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
/** Starts the long command and returns once both of its processes exist. */
async function startLong(mode: Mode, id: number) {
  const before = new Set(host.output.keys())
  const pending = Promise.resolve(bash(mode, LONG, id)).then((response) => response.text())
  const [requestId, output] = await host.waitForOutput((key, text) => !before.has(key) && /pids=\d+,\d+/.test(text))
  const pids = /pids=(\d+),(\d+)/.exec(output)!.slice(1).map(Number)
  expect(pids.every(alive)).toBe(true)
  const { exited } = await processExits.observe(pids)
  return { pending, pids, requestId, exited }
}

beforeAll(async () => {
  app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  session = {
    id: 'interrupt-pty',
    mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/interrupt'),
    mcpToken: 'synthetic',
    mcpLog: [],
    registeredTools: [],
    ws: { readyState: 1 },
    mcpCallCount: 0,
    inputCount: 0,
    mcpInitialized: true,
    mcpLastError: null,
    lastActivityAt: new Date(),
  } as unknown as PtySession
  mock.sessions = [session]
  host = createInterruptHost(tasks, calls, session, (command, shell, timeout, flags, env, signal, output) =>
    runForegroundCommand(command, shell, timeout, flags, { ...env, ...treeEnv() }, signal, output),
  )
  mock.send.mockImplementation((_ws: unknown, frame: Frame) => host.onFrame(frame))
  mock.call.mockImplementation((_id: string, tool: string, input: Record<string, unknown>, signal?: AbortSignal) =>
    calls.sendMcpCall(session, tool, input, signal),
  )
  tasks.startMcpTaskDelivery(() => mock.sessions)
  tasks.registerMcpExecutor(session, executorId)
})
afterEach(async ({ task }) => {
  if (task.result?.state === 'fail') for (const controller of host.running.values()) controller.abort()
  // The HTTP interrupt and process exit precede the host's persisted outcome.
  // Finish that acknowledgement before clearing frames: delivery retries an
  // unsettled cancellation, which otherwise leaks into the next test.
  await Promise.all(host.pending)
  expect(host.running.size).toBe(0)
  expect(await tasks.mcpTasks.working()).toEqual([])
  host.cancels.length = 0
  host.acks.length = 0
})
afterAll(async () => {
  for (const controller of host.running.values()) controller.abort()
  await Promise.all(host.pending)
  await processExits.close()
  mock.sessions = []
  calls.rejectAllPending('test cleanup')
  for (const task of await tasks.mcpTasks.working())
    await tasks.mcpTasks.update(task.owner, task.taskId, (t) => {
      t.status = 'cancelled'
    })
  if (!path.resolve(mock.home).startsWith(path.resolve(os.tmpdir()) + path.sep + 'kamin-mcp-interrupt-'))
    throw new Error('Unexpected test home')
  await fs.rm(mock.home, { recursive: true, force: true })
})

describe('INC-2026-0096: interrupt stops the running host command', () => {
  it.each(['legacy', 'modern', 'task'] as const)(
    'kills the process tree and answers "interrupted" (%s call)',
    async (mode) => {
      const run = await startLong(mode, 11)
      expect(foreground.interruptSessionToolCalls(session)).toBeGreaterThan(0)
      await run.exited

      const result = rpcResult(await run.pending)
      if (mode === 'task') {
        expectTaskInterruption(result)
      } else {
        expect(result.isError).toBe(true)
        expect(result.content[0].text).toContain('Interrupted by user')
        expect(result.taskId).toBeUndefined()
      }
      expect(host.cancels).toContainEqual(
        mode === 'task'
          ? { type: 'mcp:cancel', requestId: run.requestId, taskOwner: session.mcpEndpoint!.id }
          : { type: 'mcp:cancel', requestId: run.requestId },
      )
      // The host's own "cancelled" result is acknowledged, so its outbox empties.
      await host.waitForCompletion(run.requestId)
      expect(host.acks).toEqual([true])
      if (mode === 'task') {
        const task = await tasks.mcpTasks.get(session.mcpEndpoint!.id, run.requestId)
        expect(task).toMatchObject({ status: 'cancelled', cancelRequested: true })
        expect(task!.result).toMatchObject({ isError: true, cancelled: true })
      } else expect(calls.pendingMcpCalls.has(run.requestId)).toBe(false)

      const next = rpcResult(await (await bash(mode, QUICK, 12)).text())
      expect(next.isError).toBeFalsy()
      expect(next.content[0].text).toContain('next prompt works')
    },
    30_000,
  )

  it('stops ten commands in a row without leaving a process behind', async () => {
    for (let round = 0; round < 10; round++) {
      const run = await startLong(round % 2 ? 'task' : 'legacy', 100 + round)
      foreground.interruptSessionToolCalls(session)
      await run.exited
      const result = rpcResult(await run.pending)
      if (round % 2) expectTaskInterruption(result)
      else expect(result.content[0].text).toContain('Interrupted by user')
      await host.waitForCompletion(run.requestId)
      expect(host.running.has(run.requestId)).toBe(false)
    }
    expect(host.running.size).toBe(0)
  }, 60_000)

  it.each(['legacy', 'task'] as const)(
    'stops the call named by notifications/cancelled (%s call)',
    async (mode) => {
      const run = await startLong(mode, 21)
      const other = await post(mode, 'notifications/cancelled', { requestId: 999 })
      expect(other.status).toBe(202)
      expect(run.pids.every(alive)).toBe(true)

      expect((await post(mode, 'notifications/cancelled', { requestId: 21 })).status).toBe(202)
      await run.exited
      const result = rpcResult(await run.pending)
      if (mode === 'task') expectTaskInterruption(result)
      else expect(result.content[0].text).toContain('Interrupted by user')
    },
    30_000,
  )

  it('leaves another session and an explicit background task running', async () => {
    const background = rpcResult(
      await (
        await post('task', 'tools/call', { name: 'Bash', arguments: { command: LONG, run_in_background: true } }, 31)
      ).text(),
    )
    expect(background).toMatchObject({ resultType: 'task', status: 'working' })
    const [, output] = await host.waitForOutput((id, text) => id === background.taskId && /pids=\d+,\d+/.test(text))
    const pids = /pids=(\d+),(\d+)/.exec(output)!.slice(1).map(Number)
    const { exited } = await processExits.observe(pids)

    const stranger = { ...session, id: 'other-pty' } as PtySession
    expect(foreground.interruptSessionToolCalls(stranger)).toBe(0)
    expect(foreground.interruptSessionToolCalls(session)).toBe(0)
    expect(pids.every(alive)).toBe(true)
    expect(host.cancels).toEqual([])

    expect((await post('task', 'tasks/cancel', { taskId: background.taskId }, 32)).status).toBe(200)
    await exited
  }, 30_000)
})

it('returns the confirmed cancellation if the executor settles before the final read', async () => {
  const run = await startLong('task', 43)
  const read = tasks.mcpTasks.get.bind(tasks.mcpTasks)
  const get = vi.spyOn(tasks.mcpTasks, 'get').mockImplementation(async (owner, id) => {
    if (id === run.requestId) await host.waitForCompletion(run.requestId)
    return read(owner, id)
  })
  try {
    expect(foreground.interruptSessionToolCalls(session)).toBe(1)
    const result = rpcResult(await run.pending)
    expect(result).toMatchObject({ resultType: 'complete', cancelled: true, isError: true })
    expect(result.content[0].text).toContain('[Command cancelled; termination requested]')
    await run.exited
  } finally {
    get.mockRestore()
  }
}, 30_000)

it('answers a Stop with the cancellation outcome when the task store refuses every read', async () => {
  const run = await startLong('task', 42)
  const update = vi.spyOn(tasks.mcpTasks, 'update').mockRejectedValueOnce(new Error('fixture queue full'))
  const get = vi.spyOn(tasks.mcpTasks, 'get').mockRejectedValue(new Error('fixture queue full'))
  try {
    expect(foreground.interruptSessionToolCalls(session)).toBe(1)
    const result = rpcResult(await run.pending)
    expect(result).toMatchObject({ resultType: 'task', taskId: run.requestId, isError: true })
    expect(result.content[0].text).toContain('Cancellation not accepted')
    expect(result.content[0].text).toContain(run.requestId)
  } finally {
    update.mockRestore()
    get.mockRestore()
    await tasks.cancelMcpTask(session, run.requestId)
    await run.exited
  }
}, 30_000)

it('reports a rejected durable cancellation without claiming the task stopped', async () => {
  const run = await startLong('task', 41)
  const update = vi.spyOn(tasks.mcpTasks, 'update').mockRejectedValueOnce(new Error('fixture disk full'))
  try {
    expect(foreground.interruptSessionToolCalls(session)).toBe(1)
    const result = rpcResult(await run.pending)
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toContain('Cancellation not accepted')
    expect(result.content[0].text).toContain('fixture disk full')
    expect(result.content[0].text).toContain(run.requestId)
    expect(host.cancels).toEqual([])
    expect(run.pids.every(alive)).toBe(true)
    expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, run.requestId))?.cancelRequested).toBeFalsy()
  } finally {
    update.mockRestore()
    await tasks.cancelMcpTask(session, run.requestId)
    await run.exited
  }
}, 30_000)
