import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { callTiming, cancelMcpCall, checkToolPermission, handleMcpCall, type McpCallCtx } from './mcp-call-ctx.test-support'
import { PermissionManager } from '@kamin/bridge-host/main/mcp/permission-manager'
import { clearUserDenyRuleCache } from '@kamin/bridge-host/main/mcp/user-deny-rules'
import { McpResultOutbox } from '@kamin/bridge-client/host'

const execute = vi.hoisted(() => vi.fn())
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: execute }))

afterEach(() => vi.clearAllMocks())

describe('component reads use the host Read policy', () => {
  it.each(['user', 'project', 'plugin'])('denies %s component before execution', async (source) => {
    const permissions = new PermissionManager()
    permissions.setSessionPermission('Read', 'deny')
    const denyMcp = vi.fn()
    const ctx = {
      window: { webContents: { send: vi.fn() } }, tabId: 'component',
      pendingMcpCalls: new Map(), pendingPermissions: new Map(),
      permissionMode: () => 'default', permissionManager: permissions, denyMcp,
    } as unknown as McpCallCtx
    await handleMcpCall(ctx, { requestId: source, toolName: 'Read', input: { file_path: `/host/${source}/SKILL.md` } })
    expect(denyMcp).toHaveBeenCalledWith(source, 'Permission denied by policy')
    expect(execute).not.toHaveBeenCalled()
  })
})

describe('planning workspace boundary', () => {
  it.each([
    ['Read', true], ['AskUserQuestion', true], ['ExitPlanMode', true],
    ['Write', false], ['Edit', false], ['Bash', false], ['Agent', false],
    ['unknown-tool', false],
  ] as const)('allows %s in read-only mode: %s', async (toolName, allowed) => {
    const ctx = {
      permissionMode: () => 'readOnly',
      permissionManager: new PermissionManager(),
    } as unknown as McpCallCtx
    expect(await checkToolPermission(ctx, 'plan', toolName, {})).toEqual(
      allowed ? { allowed: true } : { allowed: false, reason: 'Workspace tool blocked by read-only policy' },
    )
  })
})

it('shows the employee an acknowledged execution failure with its original reason', async () => {
  const result = { isError: true, content: [{ type: 'text', text: 'synthetic execution reason' }] }
  execute.mockResolvedValue(result)
  const publish = vi.fn()
  const ctx = { window: { webContents: { send: publish } }, tabId: 'tab', pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions', permissionManager: {}, denyMcp: vi.fn(),
    deliverResult: async (outcome: unknown) => outcome } as unknown as McpCallCtx
  await handleMcpCall(ctx, { requestId: 'failed', toolName: 'Write', input: {} })
  expect(publish.mock.calls.at(-1)?.[2]).toMatchObject({ status: 'failed', result })
})

describe('INC-2026-0057 result delivery', () => {
  it('retains a completed tool while its response has no server acknowledgement', async () => {
    execute.mockResolvedValue('synthetic result')
    const publish = vi.fn()
    const pending = new Map()
    const ctx = {
      window: { webContents: { send: publish } },
      tabId: 'tab-a',
      send: vi.fn(),
      pendingMcpCalls: pending,
      pendingPermissions: new Map(),
      permissionMode: () => 'bypassPermissions',
      permissionManager: {},
      denyMcp: vi.fn(),
      deliverResult: () => new Promise<void>(() => {}),
    } as unknown as McpCallCtx
    void handleMcpCall(ctx, { requestId: 'request-a', toolName: 'Write', input: {} })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(pending.has('request-a')).toBe(true)
    expect(publish.mock.calls.some((call) => call[2]?.status === 'completed')).toBe(false)
  })

  it.each(['success', 'error'])(
    'executes %s once across duplicate calls and lost response acknowledgement',
    async (kind) => {
      const frames: string[] = []
      const outbox = new McpResultOutbox((frame) => {
        frames.push(frame)
        return true
      })
      outbox.attach('s')
      if (kind === 'success') execute.mockResolvedValue('result')
      else execute.mockRejectedValue(new Error('synthetic execution failure'))
      const publish = vi.fn()
      const ctx = {
        window: { webContents: { send: publish } },
        tabId: 'tab-a',
        send: vi.fn(),
        pendingMcpCalls: new Map(),
        pendingPermissions: new Map(),
        permissionMode: () => 'bypassPermissions',
        permissionManager: {},
        denyMcp: vi.fn(),
        reportDeliveryFailure: vi.fn(),
        deliverResult: (outcome: any) => outbox.deliver('s', outcome),
      } as unknown as McpCallCtx
      const msg = { requestId: 'r', toolName: 'Write', input: {} }
      const first = handleMcpCall(ctx, msg)
      await vi.waitFor(() => expect(frames).toHaveLength(1))
      await handleMcpCall(ctx, msg)
      outbox.detach()
      outbox.attach('s')
      expect(frames).toHaveLength(2)
      expect(frames[0]).toBe(frames[1])
      expect(execute).toHaveBeenCalledOnce()
      expect(ctx.pendingMcpCalls.has('r')).toBe(true)
      outbox.acknowledge('s', 'r', true)
      await first
      expect(ctx.pendingMcpCalls.size).toBe(0)
      expect(publish.mock.calls.filter((call) => call[2]?.status === (kind === 'success' ? 'completed' : 'failed'))).toHaveLength(1)
      outbox.dispose()
    },
  )
})
describe('task execution cancellation', () => {
  it('aborts only the addressed owner and returns the outcome through the existing delivery channel', async () => {
    execute.mockImplementation(
      (_tool, _input, context) =>
        new Promise((resolve) =>
          context.signal.addEventListener('abort', () => resolve('cancelled'), {
            once: true,
          }),
        ),
    )
    const delivered = vi.fn().mockResolvedValue(undefined)
    const ctx = {
      window: { webContents: { send: vi.fn() } },
      tabId: 'tab',
      send: vi.fn(),
      pendingMcpCalls: new Map(),
      pendingPermissions: new Map(),
      permissionMode: () => 'bypassPermissions',
      permissionManager: {},
      denyMcp: vi.fn(),
      reportDeliveryFailure: vi.fn(),
      deliverResult: delivered,
    } as unknown as McpCallCtx
    const running = handleMcpCall(ctx, {
      requestId: 'task',
      taskOwner: 'owner',
      toolName: 'Bash',
      input: {},
    })
    await vi.waitFor(() => expect(execute).toHaveBeenCalledOnce())
    cancelMcpCall(ctx, 'task', 'other')
    expect(ctx.pendingMcpCalls.get('task')!.controller!.signal.aborted).toBe(false)
    cancelMcpCall(ctx, 'task', 'owner')
    await running
    expect(delivered).toHaveBeenCalledWith({
      type: 'mcp:response',
      requestId: 'task',
      taskOwner: 'owner',
      result: 'cancelled',
      timing: { queuedMs: expect.any(Number), toolMs: expect.any(Number), totalMs: expect.any(Number) },
    })
    expect(ctx.pendingMcpCalls.size).toBe(0)
  })
})

describe('session shell directory', () => {
  it('passes the current connection cwd outside model-controlled input', async () => {
    execute.mockResolvedValue('done')
    const ctx = {
      window: { webContents: { send: vi.fn() } },
      tabId: 'tab',
      pendingMcpCalls: new Map(),
      pendingPermissions: new Map(),
      permissionMode: () => 'bypassPermissions',
      permissionManager: {},
      denyMcp: vi.fn(),
      workingDirectory: () => '/session project',
      deliverResult: async (outcome: unknown) => outcome,
    } as unknown as McpCallCtx
    await handleMcpCall(ctx, { requestId: 'cwd', toolName: 'Bash', input: { command: 'pwd', cwd: '/untrusted' } })
    expect(execute.mock.lastCall?.[2].cwd).toBe('/session project')
  })
})

describe('call timing for the server trace', () => {
  it('measures only a requested task hook round trip and keeps inclusive wire timings', async () => {
    const deliverResult = vi.fn(async outcome => outcome)
    const pendingMcpCalls = new Map()
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const ctx = {
      window: { webContents: { send: vi.fn() } }, tabId: 'todo',
      pendingMcpCalls, pendingPermissions: new Map(),
      permissionMode: () => 'bypassPermissions', permissionManager: {},
      send: () => {
        now += 1234
        pendingMcpCalls.get('task').finishTaskHook(true)
      },
      deliverResult,
    } as unknown as McpCallCtx
    execute.mockImplementationOnce(async (_tool, _input, context) => {
      now += 3
      await context.checkTaskChanges(['a'], [])
      now += 2
      return 'done'
    })
    try {
      await handleMcpCall(ctx, { requestId: 'task', toolName: 'TodoWrite', input: {}, taskCompletionHook: true })
      expect(deliverResult.mock.calls[0]![0].timing).toEqual({
        queuedMs: 0, toolMs: 1239, taskHookMs: 1234, totalMs: 1239,
      })
    } finally { clock.mockRestore() }
  })

  it('reports queue, tool and total durations on this host', () => {
    expect(callTiming(100, 103.44, 153.46, 155)).toEqual({ queuedMs: 3.4, toolMs: 50, totalMs: 55 })
    expect(callTiming(10, 9, 9, 9)).toEqual({ queuedMs: 0, toolMs: 0, totalMs: 0 })
  })
})

describe('user permissions.deny precedence in bypassPermissions mode', () => {
  it('blocks Read, Edit, and Bash matching project permissions.deny even in bypassPermissions', async () => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-pipeline-deny-'))
    try {
      fs.mkdirSync(path.join(cwd, '.claude'), { recursive: true })
      fs.writeFileSync(
        path.join(cwd, '.claude', 'settings.json'),
        JSON.stringify({ permissions: { deny: ['Read(secret.txt)', 'Edit(.env)', 'Bash(rm -rf:*)'] } }),
        'utf8',
      )
      clearUserDenyRuleCache()
      const denyMcp = vi.fn()
      const ctx = {
        window: { webContents: { send: vi.fn() } },
        tabId: 'bypass-tab',
        pendingMcpCalls: new Map(),
        pendingPermissions: new Map(),
        permissionMode: () => 'bypassPermissions',
        permissionManager: new PermissionManager(),
        workingDirectory: () => cwd,
        denyMcp,
      } as unknown as McpCallCtx

      await handleMcpCall(ctx, { requestId: 'r1', toolName: 'Read', input: { file_path: path.join(cwd, 'secret.txt') } })
      expect(denyMcp).toHaveBeenCalledWith('r1', 'Permission denied by user deny rule: Read(secret.txt)')
      await handleMcpCall(ctx, { requestId: 'r2', toolName: 'Edit', input: { file_path: path.join(cwd, '.env') } })
      expect(denyMcp).toHaveBeenCalledWith('r2', 'Permission denied by user deny rule: Edit(.env)')
      await handleMcpCall(ctx, { requestId: 'r3', toolName: 'Bash', input: { command: 'rm -rf /tmp/x' } })
      expect(denyMcp).toHaveBeenCalledWith('r3', 'Permission denied by user deny rule: Bash(rm -rf:*)')
      expect(execute).not.toHaveBeenCalled()

      execute.mockResolvedValue('ok')
      const allowed = await checkToolPermission(ctx, 'r4', 'Read', { file_path: path.join(cwd, 'public.txt') })
      expect(allowed).toEqual({ allowed: true })
    } finally {
      clearUserDenyRuleCache()
      fs.rmSync(cwd, { recursive: true, force: true })
    }
  })
})

it.each([true, false])('forwards only live, requested activity (progress: %s)', async (progress) => {
  const send = vi.fn()
  const ctx = {
    window: { webContents: { send: vi.fn() } }, tabId: 'search',
    send, pendingMcpCalls: new Map(), pendingPermissions: new Map(),
    permissionMode: () => 'bypassPermissions',
    deliverResult: async (value: unknown) => value,
  } as unknown as McpCallCtx
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  let report: (() => void) | undefined
  execute.mockImplementationOnce(async (_name, _args, context) => {
    report = context.onProgress
    report?.()
    now += 15_000
    report?.()
    report?.()
    now += 15_000
    report?.()
    cancelMcpCall(ctx, 'current')
    now += 15_000
    report?.()
    return { content: [] }
  })
  try {
    await handleMcpCall(ctx, { requestId: 'current', toolName: 'Grep', input: { progress: true }, progress })
    now += 15_000
    report?.()
    expect(send.mock.calls).toEqual(progress ? [1, 2].map(step => [{ type: 'mcp:progress', requestId: 'current', step }]) : [])
  } finally {
    clock.mockRestore()
  }
})
