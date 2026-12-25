// Real HTTP handler and task persistence, synthetic WS only; no CLI or host profile.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Hono } from 'hono'
import type { PtySession } from '../types/pty'
import { MODERN_MCP, TASK_EXTENSION } from './mcp-modern'
import { McpTaskStore, TASK_LIMITS, taskView, type TaskRecord } from './mcp-task-store'
import { mcpInstructions } from './mcp-instructions'
import * as toolHooks from '../hooks/codex-tool-hooks'

const mock = vi.hoisted(() => ({ home: '', sessions: [] as PtySession[], send: vi.fn(), call: vi.fn() }))
vi.mock('node:os', async (original) => ({
  default: { ...(await original<typeof import('node:os')>()), homedir: () => mock.home },
}))
vi.mock('./session-manager', () => ({
  getSession: (id: string) => mock.sessions.find((s) => s.id === id),
  sendMcpCall: mock.call,
}))
vi.mock('./session-ws-sockets', () => ({ getSessionWs: vi.fn() }))
vi.mock('./session-io', () => ({ sendToClient: mock.send }))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn() }))
vi.mock('../events/bus', () => ({ eventBus: { emit: vi.fn() } }))
let tasks: typeof import('./mcp-tasks')
let deliveryTick: () => void
let app: Hono
let session: PtySession
const executorId = '11111111-1111-4111-8111-111111111111'
function ready() {
  session.ws = { readyState: 1 } as PtySession['ws']
  tasks.registerMcpExecutor(session, executorId)
}
function settle(outcome: Parameters<typeof tasks.settleMcpTask>[1]) {
  return tasks.settleMcpTask(session, { ...outcome, executorId })
}
const meta = {
  'io.modelcontextprotocol/protocolVersion': MODERN_MCP,
  'io.modelcontextprotocol/clientCapabilities': { extensions: { [TASK_EXTENSION]: {} } },
}
function request(method: string, params: Record<string, unknown> = {}, optIn = true, id = 1) {
  return app.request('/mcp/' + session.mcpEndpoint!.id, {
    method: 'POST',
    headers: {
      authorization: 'Bearer ' + session.mcpEndpoint!.token,
      'Content-Type': 'application/json',
      'MCP-Protocol-Version': MODERN_MCP,
      'Mcp-Method': method,
      ...(method === 'tools/call' ? { 'Mcp-Name': String(params.name) } : {}),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id,
      method,
      params: { ...params, _meta: optIn ? meta : { ...meta, 'io.modelcontextprotocol/clientCapabilities': {} } },
    }),
  })
}
function rpcResult(text: string) {
  const data = text
    .split('\n')
    .filter((line) => line.startsWith('data: '))
    .map((line) => JSON.parse(line.slice(6)))
  return data.length ? data[data.length - 1].result : JSON.parse(text).result
}
const defaultForegroundGrace = TASK_LIMITS.foregroundGraceMs
afterEach(() => {
  TASK_LIMITS.foregroundGraceMs = defaultForegroundGrace
})
async function create(command = 'synthetic long command') {
  TASK_LIMITS.foregroundGraceMs = 0
  const response = await request('tools/call', { name: 'Bash', arguments: { command } })
  expect(response.status).toBe(200)
  const handle = rpcResult(await response.text())
  expect(handle).toMatchObject({ resultType: 'task', status: 'working', ttlMs: 86_400_000 })
  return handle.taskId as string
}
beforeAll(async () => {
  mock.home = await fs.mkdtemp(path.join(os.tmpdir(), 'kamin-mcp-wire-'))
  tasks = await import('./mcp-tasks')
  const { handleMcpRequest } = await import('./mcp-http-handler')
  app = new Hono().post('/mcp/:sessionId', handleMcpRequest)
  session = {
    id: 'first-pty',
    mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/conversation'),
    mcpToken: 'synthetic',
    mcpLog: [],
    registeredTools: [],
    ws: { readyState: 1 },
    lastActivityAt: new Date(),
  } as unknown as PtySession
  mock.sessions = [session]
  mock.send.mockReturnValue(true)
  tasks.startMcpTaskDelivery(() => mock.sessions)
  deliveryTick = () => {
    void tasks.drainMcpTasks()
  }
  tasks.registerMcpExecutor(session, executorId)
  mock.call.mockResolvedValue('ordinary result')
})
afterAll(async () => {
  // No active delivery after test teardown, then delete only this suite's directory.
  mock.sessions = []
  for (const task of await tasks.mcpTasks.working())
    await tasks.mcpTasks.update(task.owner, task.taskId, (t) => {
      t.status = 'cancelled'
    })
  if (!path.resolve(mock.home).startsWith(path.resolve(os.tmpdir()) + path.sep + 'kamin-mcp-wire-'))
    throw new Error('Unexpected test home')
  await fs.rm(mock.home, { recursive: true, force: true })
})
beforeEach(() => {
  ready()
})
describe('MCP Tasks HTTP / WS lifecycle', () => {
  it.each([false, true])('expires only provably unoffered tasks after restart (offered=%s)', async (offered) => {
    Object.assign(session.ws, { readyState: 0 })
    const owner = session.mcpEndpoint!.id
    const task = await tasks.mcpTasks.create(owner, 'Bash', {})
    if (offered) await tasks.mcpTasks.offer(owner, task.taskId, executorId, () => {})
    await tasks.mcpTasks.update(owner, task.taskId, (record) => {
      record.executionDeadlineMs = Date.parse(record.createdAt)
    })
    const directory = path.join(mock.home, '.claude', 'bridge-mcp', 'tasks')
    // Inspect the restart image without running a second store's maintenance
    // concurrently with the live delivery service.
    const persisted = async () => JSON.parse(await fs.readFile(path.join(directory, task.taskId + '.json'), 'utf8'))
    expect((await persisted()).delivered).toBe(offered ? true : undefined)
    tasks.registerMcpExecutor(session, executorId)
    await vi.waitFor(async () => expect((await tasks.mcpTasks.get(owner, task.taskId))?.cancelRequested).toBe(true))
    expect((await persisted()).status).toBe(offered ? 'working' : 'cancelled')
    if (offered)
      await settle({ type: 'mcp:response', requestId: task.taskId, taskOwner: owner, result: 'factual success' })
  })

  it('keeps an unread subscription result protected when the stream is lost', async () => {
    const id = await create()
    const response = await request('subscriptions/listen', { notifications: { taskIds: [id] } })
    await settle({
      type: 'mcp:response',
      requestId: id,
      taskOwner: session.mcpEndpoint!.id,
      result: 'unread stream result',
    })
    await response.body!.cancel()
    const previous = TASK_LIMITS.perOwner
    try {
      TASK_LIMITS.perOwner = 1
      const next = await tasks.mcpTasks.create(session.mcpEndpoint!.id, 'Bash', {})
      const retained = await tasks.mcpTasks.get(session.mcpEndpoint!.id, id)
      expect(retained?.status).toBe('completed')
      expect(retained?.resultIssuedAt).toBeUndefined()
      await tasks.mcpTasks.settle(session.mcpEndpoint!.id, next.taskId, 'cleanup', undefined, executorId)
    } finally {
      TASK_LIMITS.perOwner = previous
    }
  })

  it.each(
    ['Bash', 'PowerShell'].flatMap((name) =>
      [false, true].flatMap((background) => [false, true].map((offline) => ({ name, background, offline }))),
    ),
  )(
    'preserves main-host Tasks: $name background=$background initiallyOffline=$offline',
    async ({ name, background, offline }) => {
      session.ws = { readyState: offline ? 0 : 1 } as PtySession['ws']
      mock.call.mockClear()
      TASK_LIMITS.foregroundGraceMs = 0
      try {
        const response = await request('tools/call', {
          name,
          arguments: { command: 'legacy host', run_in_background: background, timeout: 2345 },
        })
        const handle = rpcResult(await response.text())
        expect(handle).toMatchObject({ resultType: 'task', status: 'working', taskId: expect.any(String) })
        expect((await (await request('tasks/get', { taskId: handle.taskId })).json()).result.status).toBe('working')
        if (offline) {
          expect(mock.send.mock.calls.some(([, frame]) => frame.requestId === handle.taskId)).toBe(false)
          session.ws = { readyState: 1 } as PtySession['ws']
          deliveryTick()
        }
        await vi.waitFor(
          () =>
            expect(mock.send).toHaveBeenCalledWith(
              session.ws,
              expect.objectContaining({
                type: 'mcp:call',
                requestId: handle.taskId,
                taskOwner: session.mcpEndpoint!.id,
                input: { command: 'legacy host', run_in_background: background, timeout: 2345 },
              }),
            ),
          { timeout: 3_000 },
        )
        expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, handle.taskId))?.delivery).toBeUndefined()
        const frame = mock.send.mock.calls.find(
          ([, frame]) => frame.type === 'mcp:call' && frame.requestId === handle.taskId,
        )![1]
        expect('taskDeadlineMs' in frame).toBe(background)
        expect(
          await tasks.settleMcpTask(session, {
            type: 'mcp:response',
            requestId: handle.taskId,
            taskOwner: session.mcpEndpoint!.id,
            result: 'main host output',
          }),
        ).toBe(true)
        expect((await (await request('tasks/get', { taskId: handle.taskId })).json()).result).toMatchObject({
          taskId: handle.taskId,
          status: 'completed',
          result: { content: [{ text: 'main host output' }] },
        })
        expect(mock.call).not.toHaveBeenCalled()
      } finally {
        ready()
      }
    },
  )

  it('ends the calls of a client that never comes back within the detach window, with the reason and no re-run', async () => {
    const owner = session.mcpEndpoint!.id
    // The app was killed and never relaunched: one call it accepted, one it never received.
    const delivered = await create('sleep 150')
    await vi.waitFor(() =>
      expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === delivered)).toBe(
        true,
      ),
    )
    await tasks.receiveMcpReceipt(session, { requestId: delivered, taskOwner: owner, executorId, state: 'running' })
    Object.assign(session.ws, { readyState: 0 })
    const undelivered = (await tasks.mcpTasks.create(owner, 'Bash', { command: 'never offered' })).taskId
    mock.send.mockClear()
    await tasks.settleAbandonedTasks(session, 10 * 60 * 1000)
    const ended = (await tasks.mcpTasks.get(owner, delivered))!
    expect(ended.result).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('did not come back within 10 minutes') }],
    })
    expect(taskView(ended).status).not.toBe('working')
    expect(taskView((await tasks.mcpTasks.get(owner, undelivered))!).status).toBe('cancelled')
    // Nobody is there to run it again: nothing is offered.
    expect(mock.send.mock.calls.filter(([, frame]) => frame.type === 'mcp:call')).toEqual([])
  })

  it('fails a command whose app was killed mid-run with the reason, and runs a read again (INC-2026-0186)', async () => {
    const { settleLostTask, LOST_RUN_REASON } = await import('./mcp-task-lost')
    const owner = session.mcpEndpoint!.id
    // The killed app had accepted a Bash command; the relaunched app's journal reports it lost.
    const id = await create('sleep 150')
    await vi.waitFor(() =>
      expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === id)).toBe(true),
    )
    await tasks.receiveMcpReceipt(session, { requestId: id, taskOwner: owner, executorId, state: 'running' })
    await settleLostTask(session, { requestId: id, taskOwner: owner, executorId })
    const failed = await tasks.mcpTasks.get(owner, id)
    expect(JSON.stringify(failed?.result)).toContain('closed or restarted before the call finished')
    expect(failed?.result).toMatchObject({ isError: true, content: [{ text: LOST_RUN_REASON }] })
    // Not pending any more: the agent waiting on it gets an answer.
    expect(failed && taskView(failed).status).not.toBe('working')
    // A lost receipt from another executor, or for a settled task, changes nothing.
    await settleLostTask(session, {
      requestId: id,
      taskOwner: owner,
      executorId: '22222222-2222-4222-8222-222222222222',
    })
    expect((await tasks.mcpTasks.get(owner, id))?.result).toEqual(failed?.result)

    // A call that only reads is offered again to the new instance, marked as a re-run.
    const readId = (await tasks.mcpTasks.create(owner, 'Read', { file_path: '/synthetic' })).taskId
    deliveryTick()
    await vi.waitFor(() =>
      expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === readId)).toBe(
        true,
      ),
    )
    await tasks.receiveMcpReceipt(session, { requestId: readId, taskOwner: owner, executorId, state: 'running' })
    mock.send.mockClear()
    await settleLostTask(session, { requestId: readId, taskOwner: owner, executorId })
    expect(mock.send.mock.calls.map(([, frame]) => frame)).toEqual([
      expect.objectContaining({ type: 'mcp:call', requestId: readId, toolName: 'Read', rerunLost: true, executorId }),
    ])
    expect(taskView((await tasks.mcpTasks.get(owner, readId))!).status).toBe('working')
  })

  it.each(['running', 'indeterminate'] as const)(
    'reconciles accepted %s commands with bounded identifier-only traffic',
    async (state) => {
      const id = await create('x'.repeat(60_000))
      await vi.waitFor(() =>
        expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === id)).toBe(
          true,
        ),
      )
      await tasks.receiveMcpReceipt(session, { requestId: id, taskOwner: session.mcpEndpoint!.id, executorId, state })
      mock.send.mockClear()
      for (let repeat = 0; repeat < 5; repeat++) {
        tasks.registerMcpExecutor(session, executorId)
        await vi.waitFor(() =>
          expect(
            mock.send.mock.calls.filter(([, frame]) => frame.type === 'mcp:task-status' && frame.requestId === id)
              .length,
          ).toBeGreaterThan(repeat),
        )
      }
      const frames = mock.send.mock.calls.map(([, frame]) => frame).filter((frame) => frame.requestId === id)
      expect(frames.every((frame) => frame.type === 'mcp:task-status' && !('input' in frame))).toBe(true)
      expect(Buffer.byteLength(JSON.stringify(frames))).toBeLessThan(5000)
      const record = await tasks.mcpTasks.get(session.mcpEndpoint!.id, id)
      expect(record?.status).toBe(state === 'running' ? 'working' : 'indeterminate')
      if (state === 'indeterminate') {
        const save = vi.spyOn(tasks.mcpTasks as unknown as { store(task: unknown): Promise<void> }, 'store')
        await tasks.receiveMcpReceipt(session, {
          requestId: id,
          taskOwner: session.mcpEndpoint!.id,
          executorId,
          state: 'running',
        })
        expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.status).toBe('indeterminate')
        expect(save).not.toHaveBeenCalled()
        expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.lastUpdatedAt).toBe(record?.lastUpdatedAt)
        save.mockRestore()
      }
      await settle({
        type: 'mcp:response',
        requestId: id,
        taskOwner: session.mcpEndpoint!.id,
        result: 'factual success',
      })
      expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.status).toBe('completed')
    },
  )

  it.each([
    ['running', 'running'],
    ['indeterminate', 'indeterminate'],
    ['running', 'indeterminate'],
    ['indeterminate', 'running'],
  ] as const)(
    'serializes duplicate receipts without refreshing or publishing unchanged state: %s then %s',
    async (first, second) => {
      const id = await create()
      const owner = session.mcpEndpoint!.id
      await vi.waitFor(() =>
        expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === id)).toBe(
          true,
        ),
      )
      const save = vi.spyOn(tasks.mcpTasks as unknown as { store(task: { taskId: string }): Promise<void> }, 'store')
      const notifications = await import('./mcp-tool-notify')
      const notify = vi.spyOn(notifications, 'notifyTaskChanged')
      await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          tasks.receiveMcpReceipt(session, {
            requestId: id,
            taskOwner: owner,
            executorId,
            state: i === 0 ? first : second,
          }),
        ),
      )
      const expectedChanges = first === 'running' && second === 'indeterminate' ? 2 : 1
      expect(save.mock.calls.filter(([task]) => task.taskId === id)).toHaveLength(expectedChanges)
      expect(notify.mock.calls.filter(([, task]) => task.taskId === id)).toHaveLength(expectedChanges)
      const before = await tasks.mcpTasks.get(owner, id)
      save.mockClear()
      notify.mockClear()
      await Promise.all(
        ['running', 'indeterminate'].map((state) =>
          tasks.receiveMcpReceipt(session, {
            requestId: id,
            taskOwner: owner,
            executorId: 'wrong-executor',
            state: state as 'running' | 'indeterminate',
          }),
        ),
      )
      await tasks.receiveMcpReceipt(session, { requestId: id, taskOwner: owner, executorId, state: second })
      expect(save).not.toHaveBeenCalled()
      expect(notify).not.toHaveBeenCalled()
      expect((await tasks.mcpTasks.get(owner, id))?.lastUpdatedAt).toBe(before?.lastUpdatedAt)
      save.mockRestore()
      await settle({ type: 'mcp:response', requestId: id, taskOwner: owner, result: 'factual success' })
      notify.mockClear()
      await tasks.receiveMcpReceipt(session, { requestId: id, taskOwner: owner, executorId, state: 'running' })
      expect(notify).not.toHaveBeenCalled()
      notify.mockRestore()
    },
  )

  it.each([false, true])(
    'bounds a legacy delivered task after restart even if stop was requested=%s',
    async (stopped) => {
      Object.assign(session.ws, { readyState: 0 })
      const id = await create()
      const owner = session.mcpEndpoint!.id
      await tasks.mcpTasks.offerLegacy(owner, id, () => true)
      await tasks.mcpTasks.update(owner, id, (task) => {
        task.executionDeadlineMs = Date.now() + 60_000
        task.cancelRequested = stopped
      })
      // Persisted image is exactly the crash window before the legacy ws.send.
      // Restart from a snapshot: two live stores must not maintain one directory.
      const snapshot = path.join(mock.home, `legacy-restart-${id}`)
      await fs.mkdir(snapshot)
      await fs.copyFile(
        path.join(mock.home, '.claude', 'bridge-mcp', 'tasks', `${id}.json`),
        path.join(snapshot, `${id}.json`),
      )
      const recovered = new McpTaskStore(snapshot)
      expect(await recovered.get(owner, id)).toMatchObject({ delivered: true, status: 'working' })
      await tasks.mcpTasks.update(owner, id, (task) => {
        // A valid expired deadline cannot precede the persisted creation time.
        task.executionDeadlineMs = Date.parse(task.createdAt)
      })
      ready()
      await vi.waitFor(
        async () =>
          expect(await tasks.mcpTasks.get(owner, id)).toMatchObject({
            status: 'indeterminate',
            cancelRequested: true,
          }),
        { timeout: 3000 },
      )
      expect(
        await tasks.settleMcpTask(session, {
          type: 'mcp:response',
          requestId: id,
          taskOwner: owner,
          result: 'late factual success',
        }),
      ).toBe(true)
      expect(await tasks.mcpTasks.get(owner, id)).toMatchObject({ status: 'completed' })
    },
  )

  it.each(['complete', 'withheld', 'truncated'] as const)(
    'issues BashOutput only when its body survives PostToolUse: %s',
    async (mode) => {
      const id = await create()
      const owner = session.mcpEndpoint!.id
      const output = mode === 'truncated' ? 'x'.repeat(510_000) : 'protected factual output'
      await settle({ type: 'mcp:response', requestId: id, taskOwner: owner, result: output })
      const hook = vi.spyOn(toolHooks, 'codexToolCall').mockReturnValue({
        mustFinishInline: true,
        before: async () => undefined,
        after: async (result: unknown) =>
          mode === 'withheld' ? toolHooks.hookToolError('PostToolUse: result withheld') : result,
      })
      try {
        const response = await request('tools/call', { name: 'BashOutput', arguments: { bash_id: id } })
        const text = await response.text()
        expect(text).toContain(
          mode === 'withheld' ? 'result withheld' : mode === 'truncated' ? 'Output truncated' : output,
        )
        await new Promise((resolve) => setTimeout(resolve, 20))
        expect(!!(await tasks.mcpTasks.get(owner, id))?.resultIssuedAt).toBe(mode === 'complete')
      } finally {
        hook.mockRestore()
      }
    },
  )

  it('serializes an issued tasks/get envelope exactly once', async () => {
    const id = await create()
    await settle({ type: 'mcp:response', requestId: id, taskOwner: session.mcpEndpoint!.id, result: 'one body' })
    const stringify = JSON.stringify
    let serializations = 0
    const spy = vi.spyOn(JSON, 'stringify').mockImplementation((value, ...args) => {
      if (value?.jsonrpc === '2.0' && value?.result?.taskId === id) serializations++
      return stringify(value, ...args)
    })
    try {
      expect(await (await request('tasks/get', { taskId: id })).text()).toContain('one body')
      expect(serializations).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it.each(
    ['tasks/get', 'BashOutput', 'KillShell', 'subscription'].flatMap((route) =>
      [false, true].map((read) => ({ route, read })),
    ),
  )('issues only a consumed $route response (read=$read)', async ({ route, read }) => {
    const id = await create()
    await settle({ type: 'mcp:response', requestId: id, taskOwner: session.mcpEndpoint!.id, result: 'factual outcome' })
    const response =
      route === 'subscription'
        ? await request('subscriptions/listen', { notifications: { taskIds: [id] } })
        : route === 'tasks/get'
          ? await request(route, { taskId: id })
          : await request('tools/call', { name: route, arguments: { bash_id: id } })
    expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.resultIssuedAt).toBeUndefined()
    if (read && route === 'subscription') {
      const reader = response.body!.getReader()
      await reader.read() // subscription acknowledgement
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('factual outcome')
      await reader.cancel()
    } else if (read) expect(await response.text()).toContain('factual outcome')
    else await response.body!.cancel()
    await vi.waitFor(async () =>
      expect(!!(await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.resultIssuedAt).toBe(read),
    )
  })

  it.each(['tasks/get', 'subscription'] as const)(
    'does not issue a later result when an older working snapshot is consumed through %s',
    async (route) => {
      const id = await create()
      const response =
        route === 'tasks/get'
          ? await request(route, { taskId: id })
          : await request('subscriptions/listen', { notifications: { taskIds: [id] } })
      await settle({ type: 'mcp:response', requestId: id, taskOwner: session.mcpEndpoint!.id, result: 'later fact' })
      if (route === 'tasks/get') expect(await response.text()).toContain('working')
      else {
        const reader = response.body!.getReader()
        await reader.read()
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('working')
        await reader.cancel()
      }
      expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.resultIssuedAt).toBeUndefined()
      expect(await (await request('tasks/get', { taskId: id })).text()).toContain('later fact')
      await vi.waitFor(async () =>
        expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.resultIssuedAt).toBeDefined(),
      )
    },
  )

  it('returns factual output even if recording its delivery fails', async () => {
    const id = await create()
    await settle({ type: 'mcp:response', requestId: id, taskOwner: session.mcpEndpoint!.id, result: 'readable fact' })
    const issue = vi.spyOn(tasks.mcpTasks, 'issue').mockRejectedValue(new Error('synthetic disk fault'))
    try {
      const response = await request('tasks/get', { taskId: id })
      expect(response.status).toBe(200)
      expect((await response.json()).result.result.content[0].text).toBe('readable fact')
      expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.resultIssuedAt).toBeUndefined()
    } finally {
      issue.mockRestore()
    }
  })

  it('continues delivery after another task persistence failure', async () => {
    const first = await tasks.mcpTasks.create(session.mcpEndpoint!.id, 'Bash', { command: 'blocked' })
    const second = await tasks.mcpTasks.create(session.mcpEndpoint!.id, 'Bash', { command: 'healthy' })
    const update = tasks.mcpTasks.update.bind(tasks.mcpTasks)
    const spy = vi.spyOn(tasks.mcpTasks, 'update').mockImplementation(async (owner, id, change) => {
      if (id === first.taskId) throw new Error('synthetic record unavailable')
      return update(owner, id, change)
    })
    try {
      mock.send.mockClear()
      deliveryTick()
      await expect
        .poll(
          () =>
            mock.send.mock.calls.some(
              ([, message]) => message.type === 'mcp:call' && message.requestId === second.taskId,
            ),
          { timeout: 3000 },
        )
        .toBe(true)
      expect((await tasks.mcpTasks.get(second.owner, second.taskId))?.delivered).toBe(true)
    } finally {
      spy.mockRestore()
      await tasks.mcpTasks.settle(first.owner, first.taskId, 'done', undefined, executorId)
      await tasks.mcpTasks.settle(second.owner, second.taskId, 'done', undefined, executorId)
    }
  })
  it('advertises immediate background Tasks only for opted-in clients', async () => {
    const discovery = (await (await request('server/discover')).json()).result
    expect(discovery).toMatchObject({
      resultType: 'complete',
      supportedVersions: [MODERN_MCP],
      capabilities: { extensions: { [TASK_EXTENSION]: {} } },
    })
    expect(discovery.instructions).toContain('returns a task immediately')
    const ordinary = (await (await request('server/discover', {}, false)).json()).result
    expect(ordinary.instructions).toContain('client-side bash_id')
  })
  it.each([true, false])('shares initialize/discover instructions with Tasks support = %s', async (optIn) => {
    const initialized = (await (await request('initialize', {}, optIn)).json()).result
    const discovered = (await (await request('server/discover', {}, optIn)).json()).result
    expect(initialized.instructions).toBe(mcpInstructions(optIn))
    expect(discovered.instructions).toBe(initialized.instructions)
    expect(discovered.instructions.split('Shell:')).toHaveLength(2)
  })
  it.each(['Bash', 'PowerShell'])(
    'admits explicit background %s without grace and sends a protocol deadline',
    async (tool) => {
      const started = Date.now()
      const response = await request('tools/call', {
        name: tool,
        arguments: { command: 'background-' + tool, run_in_background: true, timeout: 1 },
      })
      expect(response.headers.get('content-type')).toContain('application/json')
      const handle = rpcResult(await response.text())
      expect(handle).toMatchObject({ resultType: 'task', status: 'working' })
      expect(Date.now() - started).toBeLessThan(2000)
      await vi.waitFor(() =>
        expect(mock.send).toHaveBeenCalledWith(
          session.ws,
          expect.objectContaining({
            type: 'mcp:call',
            requestId: handle.taskId,
            taskDeadlineMs: expect.any(Number),
            input: { command: 'background-' + tool, run_in_background: true, timeout: 1 },
          }),
        ),
      )
      const task = (await tasks.mcpTasks.get(session.mcpEndpoint!.id, handle.taskId))!
      expect(task.executionDeadlineMs! - started).toBeGreaterThan(TASK_LIMITS.executionMs)
      await settle({
        type: 'mcp:response',
        requestId: handle.taskId,
        taskOwner: session.mcpEndpoint!.id,
        result: 'full background output',
      })
      expect((await (await request('tasks/get', { taskId: handle.taskId })).json()).result).toMatchObject({
        status: 'completed',
        result: { content: [{ text: 'full background output' }] },
      })
    },
  )
  it('preserves legacy background calls for clients without Tasks', async () => {
    const input = { command: 'legacy', run_in_background: true }
    const response = await request('tools/call', { name: 'Bash', arguments: input }, false)
    expect(await response.text()).toContain('ordinary result')
    expect(mock.call).toHaveBeenCalledWith(session.id, 'Bash', input, expect.any(AbortSignal), expect.any(String))
  })
  it('returns a handle before execution settles, then retains output through PTY replacement and lost ack', async () => {
    const id = await create()
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(
        session.ws,
        expect.objectContaining({ type: 'mcp:call', requestId: id, taskOwner: session.mcpEndpoint!.id }),
      ),
    )
    expect((await (await request('tasks/get', { taskId: id })).json()).result.status).toBe('working')
    const oldIdentity = session.mcpEndpoint!
    session = {
      ...session,
      id: 'replacement-pty',
      mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/conversation'),
    }
    mock.sessions = [session]
    expect(session.mcpEndpoint).toEqual(oldIdentity)
    const outcome = { type: 'mcp:response', requestId: id, taskOwner: oldIdentity.id, result: 'durable output' }
    expect(await settle(outcome)).toBe(true)
    expect(await settle({ ...outcome, result: 'duplicate' })).toBe(true)
    const response = await request('tasks/get', { taskId: id })
    expect((await response.json()).result).toMatchObject({
      resultType: 'complete',
      status: 'completed',
      result: { resultType: 'complete', content: [{ text: 'durable output' }] },
    })
    expect(response.headers.get('Mcp-Session-Id')).toBeNull()
    expect(
      mock.send.mock.calls.filter(([, frame]) => frame.type === 'mcp:call' && frame.requestId === id),
    ).not.toHaveLength(0)
  })
  it('answers a foreground command inline when it settles within the grace window', async () => {
    const pending = request('tools/call', { name: 'Bash', arguments: { command: 'quick' } })
    let frame: { requestId: string } | undefined
    await vi.waitFor(() => {
      frame = mock.send.mock.calls.map(([, f]) => f).find((f) => f.type === 'mcp:call' && f.input?.command === 'quick')
      expect(frame).toBeDefined()
    })
    await settle({
      type: 'mcp:response',
      requestId: frame!.requestId,
      taskOwner: session.mcpEndpoint!.id,
      result: 'quick output',
    })
    const result = rpcResult(await (await pending).text())
    expect(result).toMatchObject({ resultType: 'complete', content: [{ text: 'quick output' }] })
    expect(result.taskId).toBeUndefined()
  })
  it.each(['Bash', 'PowerShell'])(
    'retains the full %s foreground body when the inline response is truncated',
    async (name) => {
      const pending = request('tools/call', { name, arguments: { command: 'large-inline' } })
      let frame: { requestId: string } | undefined
      await vi.waitFor(() => {
        frame = mock.send.mock.calls
          .map(([, f]) => f)
          .find((f) => f.type === 'mcp:call' && f.input?.command === 'large-inline')
        expect(frame).toBeDefined()
      })
      const output = 'x'.repeat(510_000)
      const owner = session.mcpEndpoint!.id
      await settle({ type: 'mcp:response', requestId: frame!.requestId, taskOwner: owner, result: output })
      expect(await (await pending).text()).toContain('Output truncated')
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(await tasks.mcpTasks.get(owner, frame!.requestId)).toMatchObject({
        result: { content: [{ text: output }] },
      })
      expect((await tasks.mcpTasks.get(owner, frame!.requestId))?.resultIssuedAt).toBeUndefined()
    },
  )
  it('durably admits even a foreground command before offering it to the executor', async () => {
    const open = vi.spyOn(fs, 'open')
    const rename = vi.spyOn(fs, 'rename')
    try {
      const pending = request('tools/call', { name: 'Bash', arguments: { command: 'quick-memory' } })
      let frame: { requestId: string } | undefined
      await vi.waitFor(() => {
        frame = mock.send.mock.calls
          .map(([, f]) => f)
          .find((f) => f.type === 'mcp:call' && f.input?.command === 'quick-memory')
        expect(frame).toBeDefined()
      })
      expect(tasks.mcpTasks.isDurable(frame!.requestId)).toBe(true)
      await expect(
        fs.stat(path.join(mock.home, '.claude', 'bridge-mcp', 'tasks', `${frame!.requestId}.json`)),
      ).resolves.toBeDefined()
      await settle({
        type: 'mcp:response',
        requestId: frame!.requestId,
        taskOwner: session.mcpEndpoint!.id,
        result: 'memory output',
      })
      expect(rpcResult(await (await pending).text())).toMatchObject({ content: [{ text: 'memory output' }] })
      expect(open).toHaveBeenCalled()
      expect(rename).toHaveBeenCalled()
      expect(tasks.mcpTasks.isDurable(frame!.requestId)).toBe(true)
      await expect(
        fs.stat(path.join(mock.home, '.claude', 'bridge-mcp', 'tasks', `${frame!.requestId}.json`)),
      ).resolves.toBeDefined()
    } finally {
      open.mockRestore()
      rename.mockRestore()
    }
  })
  it('writes a foreground command to disk when it turns into a background task, so a restarted server resumes it', async () => {
    const id = await create('outlives grace')
    expect(tasks.mcpTasks.isDurable(id)).toBe(true)
    const { McpTaskStore } = await import('./mcp-task-store')
    const restarted = new McpTaskStore(path.join(mock.home, '.claude', 'bridge-mcp', 'tasks'))
    const owner = session.mcpEndpoint!.id
    expect(await restarted.get(owner, id)).toMatchObject({ status: 'working', background: true })
    expect((await restarted.working()).some((task) => task.taskId === id)).toBe(true)
    expect(await restarted.settle(owner, id, 'after restart', undefined, executorId)).toMatchObject({
      status: 'completed',
      result: { content: [{ text: 'after restart' }] },
    })
  })
  it('preserves synchronous calls when the client omits task opt-in', async () => {
    const response = await request('tools/call', { name: 'Bash', arguments: { command: 'short' } }, false)
    expect(await response.text()).toContain('ordinary result')
    expect(mock.call).toHaveBeenCalledWith(
      session.id,
      'Bash',
      { command: 'short' },
      expect.any(AbortSignal),
      expect.any(String),
    )
  })
  it('requests cancellation of a delivered task and preserves its actual success', async () => {
    const id = await create()
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(session.ws, expect.objectContaining({ type: 'mcp:call', requestId: id })),
    )
    expect((await (await request('tasks/cancel', { taskId: id })).json()).result.resultType).toBe('complete')
    expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, id))?.cancelReason).toBe('cli')
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(session.ws, {
        type: 'mcp:cancel',
        requestId: id,
        taskOwner: session.mcpEndpoint!.id,
      }),
    )
    await settle({
      type: 'mcp:response',
      requestId: id,
      taskOwner: session.mcpEndpoint!.id,
      result: 'too late',
    })
    expect((await (await request('tasks/get', { taskId: id })).json()).result).toMatchObject({
      status: 'completed',
      result: { content: [{ text: 'too late' }] },
    })
  })
  it('answers BashOutput and KillShell for a background task id here, never as a client shell id', async () => {
    const id = await create()
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(session.ws, expect.objectContaining({ type: 'mcp:call', requestId: id })),
    )
    mock.call.mockClear()

    const output = rpcResult(
      await (await request('tools/call', { name: 'BashOutput', arguments: { bash_id: id } })).text(),
    )
    expect(output.content[0].text).toContain(`Bash task ${id} is still running`)
    const kill = rpcResult(
      await (await request('tools/call', { name: 'KillShell', arguments: { bash_id: id } })).text(),
    )
    expect(kill.content[0].text).toContain(`Bash task ${id} is still running (stop requested).`)
    expect(await tasks.mcpTasks.get(session.mcpEndpoint!.id, id)).toMatchObject({
      status: 'working',
      cancelRequested: true,
      cancelReason: 'agent',
    })
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(session.ws, {
        type: 'mcp:cancel',
        requestId: id,
        taskOwner: session.mcpEndpoint!.id,
      }),
    )
    expect(mock.call).not.toHaveBeenCalled()
    // A numeric id is a client shell and still goes to the client.
    await request('tools/call', { name: 'KillShell', arguments: { bash_id: '3' } })
    expect(mock.call).toHaveBeenCalled()
  })
  it('requests cancellation on session end and waits for the delivered executor outcome', async () => {
    const delivered = await create()
    await vi.waitFor(() =>
      expect(mock.send).toHaveBeenCalledWith(
        session.ws,
        expect.objectContaining({ type: 'mcp:call', requestId: delivered }),
      ),
    )
    Object.assign(session.ws, { readyState: 0 })
    const undelivered = await create()
    const other = await tasks.mcpIdentity('synthetic-user', '/synthetic/other-conversation')
    const foreign = await tasks.mcpTasks.create(other.id, 'Bash', { command: 'other session' })
    expect(tasks.mcpTasks.hasWorkingOwner(session.mcpEndpoint!.id)).toBe(true)

    await tasks.cancelEndedSessionTasks(session)

    expect(tasks.mcpTasks.hasWorkingOwner(session.mcpEndpoint!.id)).toBe(true)
    expect(await tasks.mcpTasks.get(session.mcpEndpoint!.id, delivered)).toMatchObject({
      status: 'working',
      cancelRequested: true,
    })
    expect(await tasks.mcpTasks.get(session.mcpEndpoint!.id, undelivered)).toMatchObject({
      status: 'cancelled',
      input: {},
      cancelReason: 'session-ended',
    })
    // The CLI shows this instead of its default "Task was cancelled by the server" (owner report, 1.0.182).
    expect(taskView((await tasks.mcpTasks.get(session.mcpEndpoint!.id, undelivered))!).statusMessage).toMatch(
      /chat session ended/,
    )
    expect((await tasks.mcpTasks.get(other.id, foreign.taskId))?.status).toBe('working')
    ready()
    await settle({
      type: 'mcp:response',
      requestId: delivered,
      taskOwner: session.mcpEndpoint!.id,
      result: 'too late',
    })
    expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, delivered))?.status).toBe('completed')
    expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === undelivered)).toBe(
      false,
    )
    await tasks.mcpTasks.update(other.id, foreign.taskId, (t) => {
      t.status = 'cancelled'
    })
    ready()
  })
  it('cancels an undelivered task without ever executing it', async () => {
    Object.assign(session.ws, { readyState: 0 })
    const id = await create()
    await request('tasks/cancel', { taskId: id })
    expect((await (await request('tasks/get', { taskId: id })).json()).result.status).toBe('cancelled')
    expect(mock.send.mock.calls.some(([, frame]) => frame.type === 'mcp:call' && frame.requestId === id)).toBe(false)
    ready()
  })
  it('isolates task status, cancellation and subscriptions by authenticated owner', async () => {
    const id = await create()
    const previous = session
    session = {
      ...session,
      id: 'other-pty',
      mcpEndpoint: await tasks.mcpIdentity('other-user', '/synthetic/conversation'),
    }
    mock.sessions = [session, previous]
    expect((await request('tasks/get', { taskId: id })).status).toBe(400)
    expect((await request('tasks/cancel', { taskId: id })).status).toBe(400)
    expect(
      await settle({
        type: 'mcp:response',
        requestId: id,
        taskOwner: previous.mcpEndpoint!.id,
        result: 'wrong owner',
      }),
    ).toBe(false)
    const response = await request('subscriptions/listen', { notifications: { taskIds: [id] } })
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).not.toContain(id)
    await reader.cancel()
    session = previous
    mock.sessions = [session]
    await settle({
      type: 'mcp:response',
      requestId: id,
      taskOwner: session.mcpEndpoint!.id,
      result: 'done',
    })
  })
  it('acknowledges a subscription and sends the complete terminal result', async () => {
    const id = await create()
    // Repeated ids refer to the same task, not multiple initial events.
    const response = await request('subscriptions/listen', { notifications: { taskIds: [id, id] } })
    const reader = response.body!.getReader()
    const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes)
    expect(decode((await reader.read()).value)).toContain('notifications/subscriptions/acknowledged')
    expect(decode((await reader.read()).value)).toContain('working')
    await settle({
      type: 'mcp:response',
      requestId: id,
      taskOwner: session.mcpEndpoint!.id,
      result: 'finished',
    })
    const notification = decode((await reader.read()).value)
    expect(notification).toContain('notifications/tasks')
    expect(notification).toContain('finished')
    expect(notification).toContain('io.modelcontextprotocol/subscriptionId')
    const { closeToolNotificationStream } = await import('./mcp-tool-notify')
    closeToolNotificationStream(session.id)
    expect(decode((await reader.read()).value)).toContain('"result":{"resultType":"complete"}')
    expect((await reader.read()).done).toBe(true)
  })
  it('keeps a completion queued between the first read and opening the subscription', async () => {
    const id = await create()
    const store = tasks.mcpTasks as unknown as { read(task: TaskRecord): Promise<TaskRecord> }
    const read = store.read.bind(store)
    let finished: Promise<boolean> | undefined
    const hook = vi.spyOn(store, 'read').mockImplementation(async (task) => {
      const snapshot = await read(task)
      if (task.taskId === id && !finished)
        finished = settle({
          type: 'mcp:response',
          requestId: id,
          taskOwner: session.mcpEndpoint!.id,
          result: 'queued-result',
        })
      return snapshot
    })
    const { closeToolNotificationStream } = await import('./mcp-tool-notify')
    try {
      const response = await request('subscriptions/listen', { notifications: { taskIds: [id, 'unknown'] } })
      expect(await finished).toBe(true)
      closeToolNotificationStream(session.id)
      const events = await response.text()
      expect(events).toContain('working')
      expect(events).toContain('queued-result')
    } finally {
      hook.mockRestore()
      closeToolNotificationStream(session.id)
    }
  })
  it('replays a large completed task once without signalling a command change', async () => {
    const id = await create()
    const result = 'x'.repeat(128 * 1024) + 'end-of-result'
    await settle({ type: 'mcp:response', requestId: id, taskOwner: session.mcpEndpoint!.id, result })
    const { onCommandsChanged } = await import('./commands-change')
    const changed = vi.fn()
    const off = onCommandsChanged(changed)
    const store = tasks.mcpTasks as unknown as { read(task: TaskRecord): Promise<TaskRecord> }
    const get = vi.spyOn(store, 'read')
    try {
      const listen = (count: number) =>
        request('subscriptions/listen', { notifications: { taskIds: Array(count).fill(id) } })
      expect((await listen(65)).status).toBe(400)
      const response = await listen(64)
      expect(get).toHaveBeenCalledTimes(1)
      expect(changed).not.toHaveBeenCalled()
      const reader = response.body!.getReader()
      try {
        await reader.read() // subscription acknowledgement
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('end-of-result')
      } finally {
        await reader.cancel()
      }
    } finally {
      off()
      get.mockRestore()
    }
  })
  it('does not swallow request id zero as an unknown notification', async () => {
    expect((await request('unknown/method', {}, true, 0)).status).toBe(404)
  })
})

describe('durable admission and issued retention through the actual HTTP handler', () => {
  const limits = { ...TASK_LIMITS }
  let protectedId: string
  let protectedResult: unknown
  beforeAll(async () => {
    for (const task of await tasks.mcpTasks.working())
      await tasks.mcpTasks.settle(task.owner, task.taskId, 'test finished', undefined, executorId)
    const owner = session.mcpEndpoint!.id
    const task = await tasks.mcpTasks.create(owner, 'Bash', {})
    protectedId = task.taskId
    await tasks.mcpTasks.settle(owner, protectedId, 'unread protected output', undefined, executorId)
    protectedResult = (await tasks.mcpTasks.get(owner, protectedId))?.result
  }, 60_000)
  afterEach(() => {
    Object.assign(TASK_LIMITS, limits)
    vi.restoreAllMocks()
    mock.call.mockResolvedValue('ordinary result')
  })

  it.each(['Bash', 'PowerShell'])(
    'admits foreground %s after issued outcomes fill the retention count',
    async (name) => {
      TASK_LIMITS.perOwner = 2
      TASK_LIMITS.retained = 3
      mock.call.mockClear()
      const owner = session.mcpEndpoint!.id
      TASK_LIMITS.foregroundGraceMs = 0
      for (let i = 0; i < 5; i++) {
        const response = await request('tools/call', { name, arguments: { command: 'synthetic' } })
        expect(response.status).toBe(200)
        const id = rpcResult(await response.text()).taskId
        await tasks.mcpTasks.settle(owner, id, 'issued-' + i, undefined, executorId)
        expect((await (await request('tasks/get', { taskId: id })).json()).result.result.content[0].text).toBe(
          'issued-' + i,
        )
        await vi.waitFor(async () => expect((await tasks.mcpTasks.get(owner, id))?.resultIssuedAt).toBeDefined())
      }
      expect((await tasks.mcpTasks.get(owner, protectedId))?.result).toEqual(protectedResult)
      expect(
        await tasks.mcpTasks.settle(session.mcpEndpoint!.id, protectedId, 'lost-ACK duplicate', undefined, executorId),
      ).toMatchObject({
        result: { content: [{ text: 'unread protected output' }] },
      })
    },
  )

  it('bounds retained bytes through hundreds of actual inline foreground results and a second conversation', async () => {
    const issued = vi.spyOn(tasks.mcpTasks, 'issue')
    const settlements: Promise<unknown>[] = []
    const original = session
    const second = {
      ...session,
      id: 'second-foreground-pty',
      ws: { readyState: 1 },
      mcpEndpoint: await tasks.mcpIdentity('synthetic-user', '/synthetic/second-foreground'),
    } as PtySession
    mock.sessions = [original, second]
    tasks.registerMcpExecutor(second, executorId)
    const bytes = () => (tasks.mcpTasks as unknown as { bytes: number }).bytes
    const initialBytes = bytes()
    TASK_LIMITS.bytes = initialBytes + TASK_LIMITS.resultBytes + TASK_LIMITS.inputBytes + 512_000
    TASK_LIMITS.perOwner = 8
    const output = 'inline output '.repeat(4000)
    let lastId = ''
    mock.send.mockImplementation((ws, frame) => {
      if (frame.type === 'mcp:call' && frame.input?.command?.startsWith('inline-')) {
        lastId = frame.requestId
        const target = mock.sessions.find((candidate) => candidate.ws === ws)!
        settlements.push(
          tasks.settleMcpTask(target, {
            type: 'mcp:response',
            requestId: frame.requestId,
            taskOwner: frame.taskOwner,
            executorId,
            result: output,
          }),
        )
      }
      return true
    })
    try {
      for (let index = 0; index < 240; index++) {
        session = index % 7 === 0 ? second : original
        const name = index % 2 === 0 ? 'Bash' : 'PowerShell'
        const response = await request('tools/call', { name, arguments: { command: 'inline-' + index } })
        expect(response.status).toBe(200)
        expect(rpcResult(await response.text())).toMatchObject({ resultType: 'complete', content: [{ text: output }] })
        expect(issued).toHaveBeenLastCalledWith(session.mcpEndpoint!.id, lastId, true)
        await issued.mock.results.at(-1)!.value
        const record = await tasks.mcpTasks.get(session.mcpEndpoint!.id, lastId)
        expect(record?.resultIssuedAt).toBeDefined()
        expect(record?.result?.content).toBeUndefined()
        expect(bytes()).toBeLessThan(initialBytes + 512_000)
      }
      expect((await tasks.mcpTasks.get(original.mcpEndpoint!.id, protectedId))?.result).toEqual(protectedResult)
    } finally {
      await Promise.all(settlements)
      mock.send.mockReturnValue(true)
      session = original
      mock.sessions = [session]
    }
  }, 60_000)

  it('refuses explicit background before dispatch when unread bytes fill storage', async () => {
    TASK_LIMITS.bytes = 1
    mock.call.mockClear()
    const sent = mock.send.mock.calls.length
    const response = await request('tools/call', {
      name: 'Bash',
      arguments: { command: 'synthetic', run_in_background: true },
    })
    expect(response.status).toBe(503)
    expect((await response.json()).error.data).toEqual({ reason: 'retained_bytes', executionStarted: false })
    expect(mock.call).not.toHaveBeenCalled()
    expect(mock.send).toHaveBeenCalledTimes(sent)
    expect((await tasks.mcpTasks.get(session.mcpEndpoint!.id, protectedId))?.result).toEqual(protectedResult)
  })

  it('refuses execution under global receipt byte pressure', async () => {
    TASK_LIMITS.bytes = 1
    mock.call.mockClear()
    expect((await request('tools/call', { name: 'Bash', arguments: {} })).status).toBe(503)
    expect(mock.call).not.toHaveBeenCalled()
  })

  it('shares active capacity with ordinary calls and does not bypass that limit', async () => {
    mock.call.mockClear()
    const release = await tasks.mcpTasks.acquireInline(session.mcpEndpoint!.id)
    TASK_LIMITS.active = 1
    try {
      const response = await request('tools/call', { name: 'Bash', arguments: {} })
      expect(response.status).toBe(503)
      expect((await response.json()).error.data).toEqual({ reason: 'active_global', executionStarted: false })
      expect(mock.call).not.toHaveBeenCalled()
    } finally {
      release()
    }
  })

  it('does not bypass durable admission on repeated foreground requests', async () => {
    TASK_LIMITS.activePerOwner = 1
    mock.call.mockClear()
    const release = await tasks.mcpTasks.acquireInline(session.mcpEndpoint!.id)
    try {
      for (let attempt = 0; attempt < 3; attempt++)
        expect((await request('tools/call', { name: 'Bash', arguments: {} })).status).toBe(503)
      expect(mock.call).not.toHaveBeenCalled()
    } finally {
      release()
    }
  })

  it.each(['queue', 'write'])('does not fall back after a %s persistence failure', async (kind) => {
    mock.call.mockClear()
    if (kind === 'queue') TASK_LIMITS.queued = 0
    else {
      TASK_LIMITS.perOwner++
      vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic disk failure with a private path'))
    }
    const response = await request('tools/call', {
      name: 'Bash',
      arguments: kind === 'write' ? { run_in_background: true } : {},
    })
    expect(response.status).toBe(503)
    const body = await response.json()
    expect(body.error.data).toEqual({
      reason: kind === 'queue' ? 'persistence_queue' : 'persistence_unavailable',
      executionStarted: 'unknown',
    })
    expect(JSON.stringify(body)).not.toContain('private path')
    expect(mock.call).not.toHaveBeenCalled()
  })

  it('rejects an oversized input without executing an ordinary fallback', async () => {
    mock.call.mockClear()
    const response = await request('tools/call', {
      name: 'Bash',
      arguments: { command: 'x'.repeat(TASK_LIMITS.inputBytes) },
    })
    expect(response.status).toBe(400)
    expect((await response.json()).error.data).toEqual({ reason: 'input_bytes', executionStarted: false })
    expect(mock.call).not.toHaveBeenCalled()
  })
})
