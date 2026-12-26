import { describe, expect, it, vi } from 'vitest'
import { requestTaskCancellation, runTaskShellTool, taskIdArgument } from './mcp-task-shell-tools'
import type { TaskRecord } from './mcp-task-store'
import type { PtySession } from '../types/pty'

const session = { mcpEndpoint: { id: 'owner-1' } } as unknown as PtySession
const TASK_ID = '7fc6f8ec-cb02-4157-a260-dd46360b64da'

function task(over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    taskId: TASK_ID,
    owner: 'owner-1',
    toolName: 'Bash',
    input: {},
    status: 'working',
    createdAt: '',
    lastUpdatedAt: '',
    ttlMs: 1,
    pollIntervalMs: 1,
    ...over,
  }
}

function deps(record?: TaskRecord) {
  return { get: vi.fn(async () => record), cancel: vi.fn(async () => task({ cancelRequested: true })) }
}

describe('taskIdArgument', () => {
  it('takes task ids and leaves numeric legacy shell ids to the client', () => {
    expect(taskIdArgument({ bash_id: TASK_ID })).toBe(TASK_ID)
    expect(taskIdArgument({ shell_id: ` ${TASK_ID} ` })).toBe(TASK_ID)
    expect(taskIdArgument({ bash_id: '7' })).toBeNull()
    expect(taskIdArgument({ bash_id: 7 })).toBeNull()
    expect(taskIdArgument({})).toBeNull()
  })
})

describe('runTaskShellTool', () => {
  it.each(['BashOutput', 'KillShell'])('reports an indeterminate outcome explicitly through %s', async (name) => {
    const record = task({ status: 'indeterminate' })
    const d = { get: vi.fn(async () => record), cancel: vi.fn(async () => ({ ...record, cancelRequested: true })) }
    const result = await runTaskShellTool(session, name, { bash_id: TASK_ID }, d)
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('indeterminate outcome')
    expect(result?.content[0]?.text).toContain('will not be executed again')
    expect(d.cancel).toHaveBeenCalledTimes(name === 'KillShell' ? 1 : 0)
  })

  it.each(['get', 'cancel'] as const)('keeps storage %s failures in the server namespace', async (operation) => {
    const d = deps(task())
    d[operation].mockRejectedValueOnce(new Error('storage unavailable'))
    const result = await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, d)
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('retry')
  })

  it.each(['owner', 'task', 'shell'] as const)(
    'rejects server UUIDs with missing %s instead of forwarding',
    async (missing) => {
      const result = await runTaskShellTool(
        missing === 'owner' ? ({} as PtySession) : session,
        'KillShell',
        { bash_id: TASK_ID },
        deps(missing === 'shell' ? task({ toolName: 'Glob' }) : undefined),
      )
      expect(result?.isError).toBe(true)
    },
  )

  it('reports a stop request until the running task acknowledges it', async () => {
    const d = deps(task())
    const r = await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, d)
    expect(d.get).toHaveBeenCalledWith('owner-1', TASK_ID)
    expect(d.cancel).toHaveBeenCalledWith(session, TASK_ID, 'agent')
    expect(r?.content[0]?.text).toContain('is still running (stop requested)')
  })

  it('reports a running task and the output of a finished one on BashOutput', async () => {
    const running = await runTaskShellTool(session, 'BashOutput', { bash_id: TASK_ID }, deps(task()))
    expect(running?.content[0]?.text).toContain('is still running')
    const done = await runTaskShellTool(
      session,
      'BashOutput',
      { bash_id: TASK_ID },
      deps(task({ status: 'completed', result: { content: [{ type: 'text', text: 'bgdone\n' }] } })),
    )
    expect(done?.content[0]?.text).toBe(`Bash task ${TASK_ID} finished.\n\nbgdone\n`)
    expect(done?.isError).toBeUndefined()
  })

  it('keeps the output produced before a confirmed stop', async () => {
    const d = deps(task({ status: 'cancelled', result: { content: [{ type: 'text', text: 'before stop' }] } }))
    const reply = await runTaskShellTool(session, 'BashOutput', { bash_id: TASK_ID }, d)
    expect(reply?.content[0]?.text).toContain('was stopped.\n\nbefore stop')
  })

  it('does not cancel a task that already ended', async () => {
    const d = deps(task({ status: 'cancelled' }))
    const r = await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, d)
    expect(d.cancel).not.toHaveBeenCalled()
    expect(r?.content[0]?.text).toContain('was stopped')
  })

  it('leaves client ids and other tools to the client', async () => {
    const d = deps(task())
    expect(await runTaskShellTool(session, 'KillShell', { bash_id: '3' }, d)).toBeNull()
    expect(d.get).not.toHaveBeenCalled()
    expect(await runTaskShellTool(session, 'Read', { bash_id: TASK_ID }, deps(task()))).toBeNull()
  })
})

// Both entry points report the record returned by the atomic update, never the
// stale pre-read. Foreground HTTP wiring and real storage failure are covered
// in mcp-interrupt.integration.test.ts.
describe.each(['KillShell', 'foreground interrupt'] as const)('%s cancellation outcomes', (caller) => {
  it('reports a task that disappeared during cancellation as not accepted', async () => {
    const cancel = vi.fn(async () => undefined)
    const result =
      caller === 'KillShell'
        ? await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, { get: async () => task(), cancel })
        : await requestTaskCancellation(session, TASK_ID, cancel)
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('Cancellation not accepted')
    expect(result?.content[0]?.text).toContain(TASK_ID)
  })

  it.each([
    ['working', { status: 'working', cancelRequested: true }, 'still running (stop requested)'],
    ['working', { status: 'cancelled' }, 'was stopped'],
    ['working', { status: 'completed', result: { exitCode: 17 } }, 'finished with code 17'],
    ['working', { status: 'failed', error: { message: 'host failed' } }, 'host failed'],
  ] as const)('reports %s → %j from storage', async (_before, after, message) => {
    const cancel = vi.fn(async () => task(after as Partial<TaskRecord>))
    const result =
      caller === 'KillShell'
        ? await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, { get: async () => task(), cancel })
        : await requestTaskCancellation(session, TASK_ID, cancel)
    expect(result?.content[0]?.text).toContain(message)
    expect(result?.content[0]?.text).toContain(TASK_ID)
  })

  it.each(['queue full', 'disk full'])('reports a rejected cancellation (%s) with a retry address', async (reason) => {
    const cancel = vi.fn(async () => {
      throw new Error(reason)
    })
    const result =
      caller === 'KillShell'
        ? await runTaskShellTool(session, 'KillShell', { bash_id: TASK_ID }, { get: async () => task(), cancel })
        : await requestTaskCancellation(session, TASK_ID, cancel)
    expect(result?.isError).toBe(true)
    expect(result?.content[0]?.text).toContain('Cancellation not accepted')
    expect(result?.content[0]?.text).toContain(reason)
    expect(result?.content[0]?.text).toContain(TASK_ID)
  })
})
