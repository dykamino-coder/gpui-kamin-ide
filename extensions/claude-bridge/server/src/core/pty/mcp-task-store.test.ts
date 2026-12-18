import { testDirectory } from '../../../test-support/test-directory.mts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { McpTaskStore, TASK_LIMITS, taskView, taskDeadline } from './mcp-task-store'
vi.mock('../logging', () => ({ errorLog: vi.fn() }))
let directory: string
let clock: number
let store: McpTaskStore
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  directory = await testDirectory(path.join(os.tmpdir(), 'kamin-mcp-task-test-'))
  clock = Date.now()
  store = new McpTaskStore(directory, () => clock)
})
afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  if (!path.resolve(directory).startsWith(path.resolve(os.tmpdir()) + path.sep + 'kamin-mcp-task-test-'))
    throw new Error('Unexpected test directory')
  await fs.rm(directory, { recursive: true, force: true })
})
describe('durable bounded task lifecycle', () => {
  it('checks reported task ids by owner without cloning inputs, including after recovery', async () => {
    const own = await store.create('owner', 'Bash', { command: 'a' })
    const other = await store.create('other', 'Bash', {})
    const done = await store.create('third', 'Bash', {})
    await store.update('third', done.taskId, (task) => {
      task.status = 'completed'
    })
    const ids = [own.taskId, other.taskId, done.taskId, 'missing', own.taskId]
    for (const current of [store, new McpTaskStore(directory, () => clock)]) {
      await current.working()
      const clone = vi.spyOn(globalThis, 'structuredClone')
      expect(await current.workingIds('owner', ids)).toEqual(new Set([own.taskId]))
      expect(await current.workingIds('third', ids)).toEqual(new Set())
      expect(await current.workingIds('other', [])).toEqual(new Set())
      expect(clone).not.toHaveBeenCalled()
      clone.mockRestore()
    }
  })
  it.each(['create', 'inline'] as const)(
    'rechecks legacy owner recovery against %s admission without an owner reservation',
    async (admission) => {
      const limits = { ...TASK_LIMITS }
      TASK_LIMITS.activePerOwner = 2
      TASK_LIMITS.active = 20
      try {
        const hidden = await store.create('owner', 'Bash', {})
        await store.create('owner', 'Bash', {})
        for (const name of await fs.readdir(directory))
          if (name.startsWith(hidden.taskId) && name.endsWith('.owner')) await fs.unlink(path.join(directory, name))
        const read = fs.readFile.bind(fs)
        let blocked = true
        vi.spyOn(fs, 'readFile').mockImplementation((async (file: any, ...args: any[]) => {
          if (blocked && String(file).endsWith(hidden.taskId + '.json')) throw new Error('temporary EIO')
          return (read as any)(file, ...args)
        }) as any)
        store = new McpTaskStore(directory, () => clock)
        const task = admission === 'create' ? await store.create('owner', 'Bash', {}) : undefined
        const release = admission === 'inline' ? await store.acquireInline('owner') : undefined
        blocked = false
        expect(await store.get('owner', hidden.taskId)).toBeUndefined()
        expect((await store.working()).length).toBe(admission === 'create' ? 2 : 1)
        if (task) await store.settle('owner', task.taskId, 'done')
        release?.()
        expect(await store.get('owner', hidden.taskId)).toMatchObject({ status: 'working' })
        expect(await store.working()).toHaveLength(2)
      } finally {
        Object.assign(TASK_LIMITS, limits)
      }
    },
  )
  it.each(['working', 'completed'] as const)(
    'isolates an unreadable %s payload from other owners personal quotas across admission/recovery orders',
    async (status) => {
      const limits = { ...TASK_LIMITS }
      TASK_LIMITS.activePerOwner = 2
      TASK_LIMITS.active = 20
      try {
        const hidden = await store.create('X', 'Bash', {})
        if (status === 'completed') await store.settle('X', hidden.taskId, 'done')
        await store.create('Y', 'Bash', {})
        const read = fs.readFile.bind(fs)
        let blocked = true
        vi.spyOn(fs, 'readFile').mockImplementation((async (file: any, ...args: any[]) => {
          if (blocked && String(file).endsWith(hidden.taskId + '.json')) throw new Error('temporary EIO')
          return (read as any)(file, ...args)
        }) as any)
        for (const admission of ['create', 'inline']) {
          store = new McpTaskStore(directory, () => clock)
          if (admission === 'create') {
            const task = await store.create('Y', 'Bash', {})
            await expect(store.create('Y', 'Bash', {})).rejects.toMatchObject({ reason: 'active_owner' })
            await store.settle('Y', task.taskId, 'done')
          } else {
            const release = await store.acquireInline('Y')
            await expect(store.acquireInline('Y')).rejects.toMatchObject({ reason: 'active_owner' })
            release()
          }
        }
        blocked = false
        expect(await store.get('X', hidden.taskId)).toMatchObject({ status })
        expect((await store.working()).filter((task) => task.owner === 'Y')).toHaveLength(1)
      } finally {
        Object.assign(TASK_LIMITS, limits)
      }
    },
  )
  it.each([
    ['create', 'owner'],
    ['inline', 'owner'],
    ['create', 'global'],
    ['inline', 'global'],
  ] as const)('reserves unreadable active slots before %s admission at the %s limit', async (admission, limit) => {
    const limits = { ...TASK_LIMITS }
    TASK_LIMITS.activePerOwner = 2
    TASK_LIMITS.active = limit === 'global' ? 2 : 10
    try {
      const hidden = await store.create('owner', 'Bash', {})
      const visible = await store.create('owner', 'Bash', {})
      const read = fs.readFile.bind(fs)
      let blocked = true
      vi.spyOn(fs, 'readFile').mockImplementation((async (file: any, ...args: any[]) => {
        if (blocked && String(file).endsWith(hidden.taskId + '.json')) throw new Error('temporary EIO')
        return (read as any)(file, ...args)
      }) as any)
      store = new McpTaskStore(directory, () => clock)
      const owner = limit === 'global' ? 'other' : 'owner'
      const attempt = () => (admission === 'create' ? store.create(owner, 'Bash', {}) : store.acquireInline(owner))
      await expect(attempt()).rejects.toThrow()
      blocked = false
      expect(await store.working()).toHaveLength(2)
      await store.settle('owner', visible.taskId, 'done')
      if (admission === 'create') await expect(store.create('owner', 'Bash', {})).resolves.toBeDefined()
      else (await store.acquireInline('owner'))()
    } finally {
      Object.assign(TASK_LIMITS, limits)
    }
  })
  it.each(['stat', 'readFile'] as const)(
    'retries %s failures without quarantining valid records',
    async (operation) => {
      const unavailable = await store.create('owner', 'Bash', {})
      const healthy = await store.create('other', 'Bash', {})
      const original = fs[operation].bind(fs)
      let blocked = true
      vi.spyOn(fs, operation).mockImplementation((async (file: any, ...args: any[]) => {
        if (blocked && String(file).endsWith(unavailable.taskId + '.json')) throw new Error('temporary EIO')
        return (original as any)(file, ...args)
      }) as any)
      store = new McpTaskStore(directory, () => clock)
      for (let attempt = 0; attempt < 3; attempt++) {
        expect((await store.working()).map((task) => task.taskId)).toEqual([healthy.taskId])
        expect(await fs.readdir(directory)).not.toContain(unavailable.taskId + '.json.invalid')
      }
      blocked = false
      expect((await store.working()).map((task) => task.taskId)).toContain(unavailable.taskId)
      expect(await store.get('owner', unavailable.taskId)).toMatchObject({ status: 'working' })
    },
  )

  it.each([false, true])('expiry visibility and quota do not depend on unlink (restart=%s)', async (restart) => {
    const expired = await store.create('owner', 'Bash', {})
    await store.settle('owner', expired.taskId, 'done')
    const original = fs.unlink.bind(fs)
    vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      if (String(file).endsWith(expired.taskId + '.json')) throw new Error('temporary unlink failure')
      return original(file)
    })
    clock += TASK_LIMITS.ttlMs
    if (restart) store = new McpTaskStore(directory, () => clock)
    const retained = TASK_LIMITS.retained
    try {
      TASK_LIMITS.retained = 1
      for (let attempt = 0; attempt < 3; attempt++) {
        expect(await store.get('owner', expired.taskId)).toBeUndefined()
        expect(await store.commands('owner')).toEqual([])
      }
      expect(await store.create('owner', 'Bash', {})).toMatchObject({ status: 'working' })
    } finally {
      TASK_LIMITS.retained = retained
    }
    vi.restoreAllMocks()
    await store.working()
    expect(await fs.readdir(directory)).not.toContain(expired.taskId + '.json')
  })

  it('loads healthy tasks independently of corrupt neighbours in any order', async () => {
    const healthy = await store.create('owner', 'Bash', {})
    for (const invalid of ['null', '{', JSON.stringify({ ...healthy, input: [] })]) {
      const id = randomUUID()
      await fs.writeFile(path.join(directory, id + '.json'), invalid)
    }
    for (let restart = 0; restart < 3; restart++) {
      store = new McpTaskStore(directory, () => clock)
      expect((await store.working()).map((task) => task.taskId)).toEqual([healthy.taskId])
      expect((await store.create('other-' + restart, 'Bash', {})).status).toBe('working')
      for (const task of await store.working())
        if (task.taskId !== healthy.taskId) await store.settle(task.owner, task.taskId, 'done')
    }
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.invalid'))).toHaveLength(3)
  })
  it('retries one failed expiry without blocking other records', async () => {
    const expired = await store.create('expired', 'Bash', {})
    await store.settle('expired', expired.taskId, 'done')
    clock += TASK_LIMITS.ttlMs - 1
    const healthy = await store.create('healthy', 'Bash', {})
    clock += 2
    const unlink = fs.unlink.bind(fs)
    const blocked = path.join(directory, expired.taskId + '.json')
    vi.spyOn(fs, 'unlink').mockImplementation(async (file) => {
      if (file === blocked) throw new Error('synthetic inaccessible task')
      return unlink(file)
    })
    expect((await store.working()).map((task) => task.taskId)).toContain(healthy.taskId)
    expect((await store.settle('healthy', healthy.taskId, 'done'))?.status).toBe('completed')
    vi.restoreAllMocks()
    await store.working()
    expect(await store.get('expired', expired.taskId)).toBeUndefined()
  })
  it('retains a background deadline across restart and past the foreground execution limit', async () => {
    const fg = await store.create('owner', 'Bash', { command: 'foreground' })
    const bg = await store.create('owner-bg', 'PowerShell', {
      command: 'background',
      run_in_background: true,
    })
    expect(taskDeadline(fg)).toBe(clock + TASK_LIMITS.executionMs)
    expect(taskDeadline(bg)).toBe(clock + TASK_LIMITS.backgroundExecutionMs)
    expect(taskDeadline(bg) + 60_000).toBe(clock + TASK_LIMITS.ttlMs)
    expect(taskView(bg)).not.toHaveProperty('executionDeadlineMs')
    clock += TASK_LIMITS.executionMs + 60_001
    store = new McpTaskStore(directory, () => clock)
    await store.working()
    expect(store.hasWorkingOwner('owner')).toBe(true)
    expect(store.hasWorkingOwner('owner-bg')).toBe(true)
    expect(taskDeadline((await store.get('owner-bg', bg.taskId))!)).toBe(taskDeadline(bg))
  })
  it('retains completed output across store restart and lost acknowledgement', async () => {
    const task = await store.create('owner', 'Bash', { command: 'echo test' })
    expect(taskView(task)).not.toHaveProperty('input')
    expect(await store.get('other', task.taskId)).toBeUndefined()
    await store.settle('owner', task.taskId, {
      content: [{ type: 'text', text: 'done' }],
    })
    store = new McpTaskStore(directory, () => clock)
    const persisted = await store.get('owner', task.taskId)
    expect(persisted).toMatchObject({
      status: 'completed',
      result: {
        resultType: 'complete',
        content: [{ type: 'text', text: 'done' }],
      },
    })
    expect(await store.settle('owner', task.taskId, 'duplicate')).toEqual(persisted)
    expect(
      await store.update('owner', task.taskId, (t) => {
        t.status = 'cancelled'
      }),
    ).toEqual(persisted)
  })
  it('does not acknowledge a failed durable settlement; retry succeeds', async () => {
    const task = await store.create('owner', 'Bash', {})
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic disk failure'))
    await expect(store.settle('owner', task.taskId, 'done')).rejects.toThrow('disk failure')
    expect((await store.get('owner', task.taskId))?.status).toBe('working')
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.json'))).toEqual([task.taskId + '.json'])
    expect((await store.settle('owner', task.taskId, 'done'))?.status).toBe('completed')
  })
  it('preserves the actual successful result after cancellation was requested', async () => {
    const task = await store.create('owner', 'Bash', {})
    await store.update('owner', task.taskId, (t) => {
      t.cancelRequested = true
    })
    expect((await store.settle('owner', task.taskId, 'late output'))?.status).toBe('completed')
    expect((await store.get('owner', task.taskId))?.result?.content).toEqual([{ type: 'text', text: 'late output' }])
  })
  it('bounds active admission independently per owner and globally', async () => {
    const initial = await store.create('owner-0', 'Bash', {})
    // Load real records near capacity; serial fsyncs during fixture setup can
    // outlive the test and race the next test's directory and mocks on Windows.
    const history = Array.from({ length: TASK_LIMITS.active - 2 }, (_, index) => ({
      ...initial,
      taskId: randomUUID(),
      owner: 'owner-' + Math.floor((index + 1) / TASK_LIMITS.activePerOwner),
    }))
    for (let offset = 0; offset < history.length; offset += 32) {
      await Promise.all(
        history
          .slice(offset, offset + 32)
          .map((record) => fs.writeFile(path.join(directory, record.taskId + '.json'), JSON.stringify(record))),
      )
    }
    store = new McpTaskStore(directory, () => clock)
    await expect(store.create('owner-0', 'Bash', {})).rejects.toMatchObject({ reason: 'active_owner' })
    await store.create('new-owner', 'Bash', {})
    await expect(store.create('new-owner', 'Bash', {})).rejects.toMatchObject({ reason: 'active_global' })
    expect(await store.working()).toHaveLength(TASK_LIMITS.active)
    await store.settle(initial.owner, initial.taskId, 'done')
    await expect(store.create('owner-1', 'Bash', {})).rejects.toThrow('capacity')
    await expect(store.create('new-owner', 'Bash', {})).resolves.toHaveProperty('taskId')
  }, 60_000)
  it('expires from creation time and rejects excessive inputs/results', async () => {
    await expect(
      store.create('owner', 'Bash', {
        command: 'x'.repeat(TASK_LIMITS.inputBytes),
      }),
    ).rejects.toThrow('input_bytes')
    const task = await store.create('owner', 'Bash', {})
    await store.settle('owner', task.taskId, 'x'.repeat(TASK_LIMITS.resultBytes))
    expect((await store.get('owner', task.taskId))?.result).toMatchObject({
      outputTruncated: true,
    })
    clock += TASK_LIMITS.ttlMs
    expect(await store.get('owner', task.taskId)).toBeUndefined()
    expect(await fs.readdir(directory)).toEqual([])
  })
  it('does not create a visible handle if admission cannot be persisted', async () => {
    vi.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('synthetic admission failure'))
    await expect(store.create('owner', 'Bash', {})).rejects.toThrow('admission failure')
    expect(await store.working()).toEqual([])
    expect(await fs.readdir(directory)).toEqual([])
  })
})

describe('bounded retention preserves outcomes without blocking ordinary execution (INC-2026-0080)', () => {
  // Real limits are sized for ~50 sessions; the contract is the same at a small scale.
  const real = { ...TASK_LIMITS }
  beforeEach(() => {
    Object.assign(TASK_LIMITS, {
      retained: 48,
      perOwner: 16,
      active: 8,
      activePerOwner: 2,
    })
  })
  afterEach(() => {
    Object.assign(TASK_LIMITS, real)
  })

  async function settledTask(owner: string): Promise<string> {
    const task = await store.create(owner, 'Bash', { command: 'echo' })
    clock += 1
    await store.settle(owner, task.taskId, 'done')
    return task.taskId
  }

  it('admits a durable handle beyond the count target while preserving unissued results', async () => {
    const ids: string[] = []
    for (let i = 0; i < TASK_LIMITS.retained; i++) ids.push(await settledTask('owner-' + (i % 4)))
    await expect(store.create('fresh-owner', 'Bash', {})).resolves.toHaveProperty('taskId')
    const release = await store.acquireInline('fresh-owner')
    release()
    expect(await store.get('owner-0', ids[0]!)).toMatchObject({
      status: 'completed',
    })
    expect(await store.get('owner-1', ids[1]!)).toMatchObject({
      status: 'completed',
    })
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.json')).length).toBe(TASK_LIMITS.retained + 1)
  }, 60_000)

  it('permits ordinary execution when the same owner has a full retained history', async () => {
    for (let i = 0; i < TASK_LIMITS.perOwner; i++) await settledTask('owner')
    await expect(store.create('owner', 'Bash', {})).resolves.toHaveProperty('taskId')
    const release = await store.acquireInline('owner')
    release()
  }, 60_000)

  it('permits ordinary execution after restart over a full retained store', async () => {
    for (let i = 0; i < TASK_LIMITS.retained; i++) await settledTask('owner-' + (i % 4))
    store = new McpTaskStore(directory, () => clock)
    await expect(store.create('fresh-owner', 'Bash', {})).resolves.toHaveProperty('taskId')
    const release = await store.acquireInline('fresh-owner')
    release()
  }, 60_000)

  it('never evicts working tasks', async () => {
    for (let i = TASK_LIMITS.active; i < TASK_LIMITS.retained; i++) await settledTask('done-' + (i % 4))
    for (let i = 0; i < TASK_LIMITS.active; i++)
      await store.create('busy-' + Math.floor(i / TASK_LIMITS.activePerOwner), 'Bash', {})
    await expect(store.create('fresh-owner', 'Bash', {})).rejects.toThrow('capacity')
    expect(await store.working()).toHaveLength(TASK_LIMITS.active)
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.json')).length).toBe(TASK_LIMITS.retained)
  }, 60_000)

  it('reserves result bytes before execution instead of evicting an unexpired outcome', async () => {
    const big = 'x'.repeat(TASK_LIMITS.resultBytes - 1024)
    TASK_LIMITS.bytes = 2.5 * TASK_LIMITS.resultBytes
    const first = await store.create('owner-a', 'Bash', {})
    await store.settle('owner-a', first.taskId, big)
    clock += 1
    const second = await store.create('owner-b', 'Bash', {})
    await store.settle('owner-b', second.taskId, big)
    clock += 1
    await expect(store.create('owner-c', 'Bash', {})).rejects.toMatchObject({
      reason: 'retained_bytes',
    })
    expect(await store.get('owner-a', first.taskId)).toMatchObject({
      status: 'completed',
    })
    expect(await store.get('owner-b', second.taskId)).toMatchObject({
      status: 'completed',
    })
  })
})

it('preserves descriptions and full commands, and persists clearing without destroying agent results', async () => {
  const command = 'echo ' + 'x'.repeat(12000)
  const done = await store.create('owner', 'Bash', {
    command,
    description: 'Long build',
    run_in_background: true,
  })
  const active = await store.create('owner', 'Bash', { command, privateData: 'not for the task list' })
  const row = (await store.commands('owner')).find((t) => t.taskId === active.taskId)!
  expect(row).not.toHaveProperty('input')
  expect(row.command).toBe(command)
  await store.settle('owner', done.taskId, {
    exitCode: 0,
    content: [{ type: 'text', text: 'output' }],
  })
  const projection = (await store.commands('owner')).find((t) => t.taskId === done.taskId)!
  expect(projection).toMatchObject({
    command,
    description: 'Long build',
    result: { exitCode: 0 },
  })
  expect(projection.result).not.toHaveProperty('content')
  projection.result!.exitCode = 9
  expect((await store.commands('owner')).find((t) => t.taskId === done.taskId)?.result?.exitCode).toBe(0)
  expect(await store.commands('other')).toEqual([])
  await store.clearCommands('other')
  expect(await store.commands('owner')).toHaveLength(2)
  await store.clearCommands('owner')
  store = new McpTaskStore(directory, () => clock)
  expect((await store.commands('owner')).map((t) => t.taskId)).toEqual([active.taskId])
  expect((await store.get('owner', done.taskId))?.result?.content).toEqual([{ type: 'text', text: 'output' }])
  expect(taskView((await store.get('owner', done.taskId))!)).not.toHaveProperty('hiddenFromCommands')
})

describe('settlement wake-up', () => {
  it('wakes a waiter when the task is saved settled, not on intermediate updates', async () => {
    const task = await store.create('owner', 'Bash', { command: 'echo hi' })
    const wake = vi.fn()
    const unsubscribe = store.onSettled(task.taskId, wake)
    await store.update('owner', task.taskId, (t) => {
      t.delivered = true
    })
    expect(wake).not.toHaveBeenCalled()
    await store.settle('owner', task.taskId, { content: [{ type: 'text', text: 'hi' }] })
    expect(wake).toHaveBeenCalledTimes(1)
    unsubscribe()
  })
})
