import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { taskFiles } from './mcp-task-files'
import { McpTaskStore, TASK_LIMITS } from './mcp-task-store'

let directory: string
let store: McpTaskStore
beforeEach(async () => {
  vi.useFakeTimers()
  directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-task-files-'))
  store = new McpTaskStore(directory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.clearAllTimers()
  vi.useRealTimers()
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 5 })
})

it.each([true, false])('releases a delivered inline body without reading it again (durable=%s)', async (durable) => {
  const task = await store.create('owner', 'Bash', {}, { durable })
  const result = { content: [{ type: 'text', text: 'x'.repeat(256 * 1024) }], exitCode: 3, isError: true }
  await store.settle(task.owner, task.taskId, result)
  const read = vi.spyOn(fs, 'readFile')
  await store.issue(task.owner, task.taskId, true)
  expect(read).not.toHaveBeenCalled()
  const current = durable ? new McpTaskStore(directory) : store
  const saved = await current.get(task.owner, task.taskId)
  expect(saved?.resultIssuedAt).toBeDefined()
  expect(saved?.result).toEqual({ exitCode: 3, isError: true })
})

it('does not queue redundant repairs for durable reservations or unlink already published temporary files', async () => {
  const remove = vi.spyOn(fs, 'unlink')
  const done = await store.create('owner', 'Bash', {})
  await store.settle(done.owner, done.taskId, 'x'.repeat(256 * 1024))
  const active = await store.create('owner', 'Bash', {})
  const restarted = new McpTaskStore(directory)
  expect((await restarted.working()).map((t) => t.taskId)).toEqual([active.taskId])
  expect(vi.getTimerCount()).toBe(0)
  expect(remove).not.toHaveBeenCalled()
  expect((await restarted.get(done.owner, done.taskId))?.status).toBe('completed')
})

it('keeps only metadata while retrying deletion of a result already expired at restart', async () => {
  const task = await store.create('owner', 'Bash', {})
  await store.settle(task.owner, task.taskId, 'x'.repeat(256 * 1024))
  const restarted = new McpTaskStore(directory, () => Date.now() + TASK_LIMITS.ttlMs)
  const failure = vi.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('temporary I/O failure'))
  expect(await restarted.get(task.owner, task.taskId)).toBeUndefined()
  const retiring = (restarted as unknown as { retiring: Map<string, unknown> }).retiring
  expect(retiring.get(task.taskId)).toHaveProperty('owner', task.owner)
  expect(retiring.get(task.taskId)).not.toHaveProperty('result.content')
  failure.mockRestore()
  expect(await restarted.get(task.owner, task.taskId)).toBeUndefined()
  expect(await fs.readdir(directory)).toEqual([])
})

it('recovers in directory order with bounded parallel reads and isolated errors', async () => {
  const names = Array.from({ length: 11 }, (_, i) => i + '.json')
  await Promise.all(names.map((name) => fs.writeFile(path.join(directory, name), 'ok')))
  const stat = fs.stat.bind(fs)
  let peak = 0
  let active = 0
  vi.spyOn(fs, 'stat').mockImplementation(async (file) => {
    peak = Math.max(peak, ++active)
    try {
      if (String(file).endsWith('3.json')) throw new Error('temporary read failure')
      return await stat(file)
    } finally {
      active--
    }
  })
  const rows = []
  for await (const row of taskFiles(directory, new Set(names), 10)) rows.push(row)
  expect(rows.map((r) => r.name)).toEqual(names)
  expect(rows.filter((r) => 'error' in r).map((r) => r.name)).toEqual(['3.json'])
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(4)
})

it('rolls back the owner reservation after a temporary payload cannot be synced', async () => {
  const open = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (file, ...args) => {
    const handle = await open(file, ...args)
    if (String(file).endsWith('.tmp')) vi.spyOn(handle, 'sync').mockRejectedValue(new Error('sync failed'))
    return handle
  })
  await expect(store.create('owner', 'Bash', {})).rejects.toThrow('sync failed')
  expect(await store.working()).toEqual([])
  expect(await fs.readdir(directory)).toEqual([])
})

it('keeps the first published outcome across retries after a directory sync error', async () => {
  const { taskId } = await store.create('owner', 'Bash', {})
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  sync.mockRejectedValueOnce(new Error('sync failed')).mockRejectedValueOnce(new Error('still unavailable'))
  const publish = vi.fn()
  const settle = (value: string) => store.settle('owner', taskId, value, undefined, undefined, publish)
  await expect(settle('first')).rejects.toThrow('sync failed')
  const rename = vi.spyOn(fs, 'rename')
  await expect(settle('second')).rejects.toThrow('still unavailable')
  expect(publish).not.toHaveBeenCalled()
  expect(rename).not.toHaveBeenCalled()
  const result = await settle('third')
  expect(result?.result?.content).toEqual([{ type: 'text', text: 'first' }])
  expect(publish).toHaveBeenCalledTimes(1)
  expect(await new McpTaskStore(directory).get('owner', taskId)).toEqual(result)
})

it('never dispatches a task again after the outcome rename succeeded', async () => {
  const { taskId } = await store.create('owner', 'Bash', {})
  const neighbor = await store.create('another', 'Bash', {})
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  sync.mockRejectedValueOnce(new Error('sync failed'))
  await expect(store.settle('owner', taskId, null, 'denied')).rejects.toThrow('sync failed')
  expect((await store.get('another', neighbor.taskId))?.status).toBe('working')
  expect(sync).toHaveBeenCalledTimes(1)
  const send = vi.fn()
  await store.offer('owner', taskId, 'host', send)
  expect(send).not.toHaveBeenCalled()
  expect(await store.get('owner', taskId)).toMatchObject({ status: 'failed', error: { message: 'denied' } })
})

it('avoids a second directory flush if a durable acknowledgement has no receipt to remove', async () => {
  const { taskId } = await store.create('owner', 'Bash', {})
  await store.offer('owner', taskId, 'host', vi.fn())
  await store.settle('owner', taskId, 'ok', undefined, 'host')
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  expect(await store.acknowledgeOutcome('owner', taskId, 'host')).toBe(true)
  expect(sync).toHaveBeenCalledTimes(1)
  expect((await new McpTaskStore(directory).get('owner', taskId))?.delivery?.outcomeAcknowledged).toBe(true)
})

it('retries a failed directory flush after removing the executor receipt', async () => {
  const { taskId } = await store.create('owner', 'Bash', {})
  await store.offer('owner', taskId, 'host', vi.fn())
  await store.settle('owner', taskId, 'ok', undefined, 'host')
  const paths = store as unknown as { receiptPath(owner: string, id: string, executor: string): string }
  await fs.writeFile(paths.receiptPath('owner', taskId, 'host'), '')
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  sync.mockResolvedValueOnce().mockRejectedValueOnce(new Error('unlink flush failed'))
  await expect(store.acknowledgeOutcome('owner', taskId, 'host')).rejects.toThrow('unlink flush failed')
  expect(await store.acknowledgesRetired('owner', taskId, 'host')).toBe(false)
  expect(await store.acknowledgeOutcome('owner', taskId, 'host')).toBe(true)
  expect(sync).toHaveBeenCalledTimes(3)
})

it('does not discard an existing task if publishing an update fails', async () => {
  const task = await store.create('owner', 'Bash', {})
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  sync.mockRejectedValueOnce(new Error('update sync failed'))
  const publish = vi.fn()
  await expect(store.settle('owner', task.taskId, 'ok', undefined, undefined, publish)).rejects.toThrow(
    'update sync failed',
  )
  expect(publish).not.toHaveBeenCalled()
  const recovered = await new McpTaskStore(directory).get('owner', task.taskId)
  expect(recovered?.result?.content).toEqual([{ type: 'text', text: 'ok' }])
})

it.each([false, true])('removes a rejected admission after rename even if unlink needs a retry (%s)', async (retry) => {
  const sync = vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory')
  sync.mockResolvedValueOnce().mockRejectedValueOnce(new Error('publication sync failed'))
  if (retry) vi.spyOn(fs, 'unlink').mockRejectedValueOnce(new Error('busy'))
  await expect(store.create('owner', 'Bash', { command: 'private input' })).rejects.toThrow('publication sync failed')
  if (retry) await store.working()
  expect(await fs.readdir(directory)).toEqual([])
  expect(await new McpTaskStore(directory).commands('owner')).toEqual([])
})

it.each(['owner', 'directory'])('waits for both marker syncs before rollback when %s fails', async (failure) => {
  const pending = Promise.withResolvers<void>()
  const started = new Set<string>()
  const sync = async (kind: string) => {
    started.add(kind)
    if (kind === failure) throw new Error('marker sync failed')
    await pending.promise
  }
  const open = fs.open.bind(fs)
  vi.spyOn(fs, 'open').mockImplementation(async (file, ...args) => {
    const handle = await open(file, ...args)
    if (String(file).endsWith('.owner')) vi.spyOn(handle, 'sync').mockImplementation(() => sync('owner'))
    return handle
  })
  vi.spyOn(store as unknown as { syncDirectory(): Promise<void> }, 'syncDirectory').mockImplementation(() =>
    sync('directory'),
  )
  const rename = vi.spyOn(fs, 'rename')
  const unlink = vi.spyOn(fs, 'unlink')
  const admission = expect(store.create('owner', 'Bash', {})).rejects.toThrow('marker sync failed')
  try {
    await vi.waitFor(() => expect(started.size).toBe(2), { timeout: 1000 })
    expect(unlink).not.toHaveBeenCalled()
  } finally {
    pending.resolve()
    await admission
  }
  expect(rename).not.toHaveBeenCalled()
  expect(await fs.readdir(directory)).toEqual([])
})

it('overlaps independent reservation and payload writes but waits for both before rollback', async () => {
  const open = fs.open.bind(fs)
  const pending = Promise.withResolvers<void>()
  let started = false
  let closed = false
  vi.spyOn(fs, 'open').mockImplementation(async (file, ...args) => {
    const handle = await open(file, ...args)
    if (String(file).endsWith('.owner')) {
      vi.spyOn(handle, 'sync').mockImplementation(async () => {
        await pending.promise
        throw new Error('reservation failed')
      })
    } else if (String(file).endsWith('.tmp')) {
      started = true
      const close = handle.close.bind(handle)
      vi.spyOn(handle, 'close').mockImplementation(async () => {
        await close()
        closed = true
      })
    }
    return handle
  })
  const admission = store.create('owner', 'Bash', {})
  try {
    await vi.waitFor(() => expect(started).toBe(true), { timeout: 1000 })
  } finally {
    pending.resolve()
    await expect(admission).rejects.toThrow('reservation failed')
  }
  expect(closed).toBe(true)
  expect(await fs.readdir(directory)).toEqual([])
})

it('lets two stores write one record at the same time', async () => {
  const { owner, taskId } = await store.create('owner', 'Bash', {})
  const other = new McpTaskStore(directory)
  await other.working()
  // Both have written their temporary file before either publishes it. The
  // renames take turns: Windows refuses two at once onto one file.
  const rename = fs.rename.bind(fs)
  let waiting = 0
  let bothWritten!: () => void
  let turn = new Promise<void>((resolve) => {
    bothWritten = resolve
  })
  vi.spyOn(fs, 'rename').mockImplementation((from, to) => {
    if (++waiting === 2) bothWritten()
    const mine = turn.then(() => rename(from, to))
    turn = mine.catch(() => {})
    return mine
  })
  const names = ['first', 'second']
  const saved = await Promise.allSettled(
    [store, other].map((current, i) =>
      current.update(owner, taskId, (task) => {
        task.input = { command: names[i] }
      }),
    ),
  )
  expect(saved.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled'])
  const record = JSON.parse(await fs.readFile(path.join(directory, `${taskId}.json`), 'utf8'))
  expect(names).toContain(record.input.command)
  expect((await fs.readdir(directory)).filter((name) => name.endsWith('.tmp'))).toEqual([])
})

it('removes what a stopped write left behind, but not a write in progress', async () => {
  const { taskId } = await store.create('owner', 'Bash', {})
  const leave = async (name: string, ageMs: number) => {
    const file = path.join(directory, name)
    await fs.writeFile(file, '{}')
    const time = (Date.now() - ageMs) / 1000
    await fs.utimes(file, time, time)
  }
  const day = 86_400_000
  await leave(`${taskId}.json.tmp`, day) // the name before unique ones
  await leave(`${taskId}.json.1.0-a.tmp`, day)
  await leave(`${taskId}.json.1.0-b.tmp`, 0)
  await leave('unrelated.tmp', day)
  await new McpTaskStore(directory).working()
  expect((await fs.readdir(directory)).filter((name) => name.endsWith('.tmp')).sort()).toEqual(
    [`${taskId}.json.1.0-b.tmp`, 'unrelated.tmp'].sort(),
  )
})
