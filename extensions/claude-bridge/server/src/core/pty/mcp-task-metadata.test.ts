import { testDirectory } from '../../../test-support/test-directory.mts'
import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { errorLog } from '../logging'
import { McpTaskStore, TASK_LIMITS } from './mcp-task-store'

vi.mock('../logging', () => ({ errorLog: vi.fn() }))
// Windows has no fsync of a directory handle (mcp-task-store.ts syncDirectory
// skips it there), so a directory-sync failure cannot happen on win32.
const noDirectorySync = process.platform === 'win32'
let directory: string
let store: McpTaskStore
const limits = { ...TASK_LIMITS }
beforeEach(async () => {
  vi.useFakeTimers()
  directory = await testDirectory(path.join(os.tmpdir(), 'task-metadata-'))
  store = new McpTaskStore(directory)
})
afterEach(async () => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.restoreAllMocks()
  Object.assign(TASK_LIMITS, limits)
  await fs.rm(directory, { recursive: true, force: true })
})

describe('task payload and capacity metadata have independent recovery', () => {
  for (const fault of ['open', 'file-sync', 'directory-sync'] as const)
    it
      .skipIf(fault === 'directory-sync' && noDirectorySync)
      .each(['working', 'completed', 'failed', 'cancelled'] as const)(
      `indexes readable legacy %s records during metadata ${fault} failure`,
      async (status) => {
        const task = await store.create('owner', 'Bash', {})
        if (status !== 'working')
          await store.update('owner', task.taskId, (value) => {
            value.status = status
          })
        for (const name of await fs.readdir(directory))
          if (!name.endsWith('.json')) await fs.unlink(path.join(directory, name))
        const open = fs.open.bind(fs)
        const failure = vi.spyOn(fs, 'open').mockImplementation((async (file: any, ...args: any[]) => {
          if (fault === 'open' && !String(file).endsWith('.json')) throw new Error('metadata disk full')
          const handle = await (open as any)(file, ...args)
          if (
            (fault === 'file-sync' && String(file).endsWith('.owner')) ||
            (fault === 'directory-sync' && String(file) === directory)
          )
            vi.spyOn(handle, 'sync').mockRejectedValue(new Error('metadata sync failed'))
          return handle
        }) as any)
        for (let restart = 0; restart < 2; restart++) {
          let failed!: () => void
          const maintenanceFailed = new Promise<void>((resolve) => {
            failed = resolve
          })
          vi.mocked(errorLog).mockImplementationOnce(() => {
            failed()
          })
          store = new McpTaskStore(directory)
          for (let read = 0; read < 2; read++) expect(await store.get('owner', task.taskId)).toMatchObject({ status })
          expect(await store.commands('owner')).toHaveLength(1)
          await vi.advanceTimersByTimeAsync(100)
          await maintenanceFailed
          vi.clearAllTimers()
        }
        expect(errorLog).toHaveBeenCalledWith('Task metadata maintenance failed; will retry', expect.any(Object))
        failure.mockRestore()
        expect(await store.get('owner', task.taskId)).toMatchObject({ status })
      },
    )

  it.for(['file', 'directory'] as const)(
    'rolls back new owner files when %s sync fails before indexing',
    async (stage, context) => {
      if (stage === 'directory' && noDirectorySync) return context.skip()
      const open = fs.open.bind(fs)
      vi.spyOn(fs, 'open').mockImplementation((async (file: any, ...args: any[]) => {
        const handle = await (open as any)(file, ...args)
        if (
          (stage === 'file' && String(file).endsWith('.owner')) ||
          (stage === 'directory' && String(file) === directory)
        )
          vi.spyOn(handle, 'sync').mockRejectedValue(new Error('reservation sync failed'))
        return handle
      }) as any)
      for (let attempt = 0; attempt < 3; attempt++) {
        await expect(store.create('owner', 'Bash', {})).rejects.toThrow('reservation sync failed')
        expect(await fs.readdir(directory)).toEqual([])
      }
    },
  )

  for (const status of ['completed', 'failed', 'cancelled'] as const)
    for (const limit of ['owner', 'global'] as const)
      it.each(['create', 'inline'] as const)(
        `retains released ${limit} capacity for unreadable ${status} across restart and %s admission`,
        async (admission) => {
          TASK_LIMITS.activePerOwner = 2
          TASK_LIMITS.active = limit === 'global' ? 2 : 20
          const finished = await store.create('owner', 'Bash', {})
          await store.update('owner', finished.taskId, (task) => {
            task.status = status
          })
          await store.create('owner', 'Bash', {})
          const read = fs.readFile.bind(fs)
          vi.spyOn(fs, 'readFile').mockImplementation((async (file: any, ...args: any[]) => {
            if (String(file).endsWith(finished.taskId + '.json')) throw new Error('temporary EIO')
            return (read as any)(file, ...args)
          }) as any)
          for (let restart = 0; restart < 2; restart++) {
            store = new McpTaskStore(directory)
            const owner = limit === 'global' ? 'other' : 'owner'
            if (admission === 'create') {
              const next = await store.create(owner, 'Bash', {})
              await expect(store.create(owner, 'Bash', {})).rejects.toMatchObject({ reason: 'active_' + limit })
              await store.settle(owner, next.taskId, 'done')
            } else {
              const release = await store.acquireInline(owner)
              await expect(store.acquireInline(owner)).rejects.toMatchObject({ reason: 'active_' + limit })
              release()
            }
          }
        },
      )
  it.for(['rename', 'directory-sync'] as const)(
    'retries a failed settled marker %s without hiding the result',
    async (fault, context) => {
      if (fault === 'directory-sync' && noDirectorySync) return context.skip()
      TASK_LIMITS.activePerOwner = 1
      const task = await store.create('owner', 'Bash', {})
      const rename = fs.rename.bind(fs)
      const open = fs.open.bind(fs)
      let syncs = 0
      const failure =
        fault === 'rename'
          ? vi.spyOn(fs, 'rename').mockImplementation((async (from: any, to: any) => {
              if (String(to).endsWith('.settled')) throw new Error('marker rename failed')
              return rename(from, to)
            }) as any)
          : vi.spyOn(fs, 'open').mockImplementation((async (file: any, ...args: any[]) => {
              const handle = await (open as any)(file, ...args)
              if (String(file) === directory && ++syncs > 1)
                vi.spyOn(handle, 'sync').mockRejectedValue(new Error('marker directory sync failed'))
              return handle
            }) as any)
      const publish = vi.fn()
      await expect(
        store.settle('owner', task.taskId, 'accepted result', undefined, undefined, publish),
      ).rejects.toThrow('marker')
      expect(publish).not.toHaveBeenCalled()
      expect(await store.get('owner', task.taskId)).toMatchObject({ status: 'completed' })
      failure.mockRestore()
      await store.settle('owner', task.taskId, 'duplicate must not replace', undefined, undefined, publish)
      await store.settle('owner', task.taskId, 'another duplicate', undefined, undefined, publish)
      expect(publish).toHaveBeenCalledTimes(1)
      expect(publish.mock.calls[0]![0].result.content).toEqual([{ type: 'text', text: 'accepted result' }])
      const read = fs.readFile.bind(fs)
      vi.spyOn(fs, 'readFile').mockImplementation((async (file: any, ...args: any[]) => {
        if (String(file).endsWith(task.taskId + '.json')) throw new Error('temporary EIO')
        return (read as any)(file, ...args)
      }) as any)
      store = new McpTaskStore(directory)
      await expect(store.create('owner', 'Bash', {})).resolves.toMatchObject({ status: 'working' })
    },
  )

  it('retries a failed rollback by its known path without requiring a restart', async () => {
    const open = fs.open.bind(fs)
    const failure = vi.spyOn(fs, 'open').mockImplementation((async (file: any, ...args: any[]) => {
      const handle = await (open as any)(file, ...args)
      if (String(file).endsWith('.owner')) vi.spyOn(handle, 'sync').mockRejectedValue(new Error('sync failed'))
      return handle
    }) as any)
    const unlink = fs.unlink.bind(fs)
    const cleanup = vi.spyOn(fs, 'unlink').mockImplementation((async (file: any) => {
      if (String(file).endsWith('.owner')) throw new Error('unlink failed')
      return unlink(file)
    }) as any)
    await expect(store.create('owner', 'Bash', {})).rejects.toThrow('sync failed')
    expect((await fs.readdir(directory)).filter((name) => name.endsWith('.owner'))).toHaveLength(1)
    failure.mockRestore()
    cleanup.mockRestore()
    await vi.advanceTimersByTimeAsync(100)
    // The due maintenance has started its unlink, a real file operation that
    // the fake clock does not complete: wait for its effect, not a fixed tick.
    await vi.waitFor(async () => expect(await fs.readdir(directory)).toEqual([]))
    await expect(store.create('owner', 'Bash', {})).resolves.toHaveProperty('taskId')
  })

  it('reads healthy owners while a legacy metadata repair is suspended', async () => {
    const blocked = await store.create('blocked', 'Bash', {})
    const healthy = await store.create('healthy', 'Bash', {})
    for (const name of await fs.readdir(directory))
      if (name.startsWith(blocked.taskId) && name.endsWith('.owner')) await fs.unlink(path.join(directory, name))
    const open = fs.open.bind(fs)
    let release!: () => void
    let started!: () => void
    const waiting = new Promise<void>((resolve) => {
      release = resolve
    })
    const entered = new Promise<void>((resolve) => {
      started = resolve
    })
    vi.spyOn(fs, 'open').mockImplementation((async (file: any, ...args: any[]) => {
      if (String(file).includes(blocked.taskId) && String(file).endsWith('.owner')) {
        started()
        await waiting
      }
      return (open as any)(file, ...args)
    }) as any)
    store = new McpTaskStore(directory)
    expect(await store.get('healthy', healthy.taskId)).toHaveProperty('status', 'working')
    const maintenance = vi.advanceTimersByTimeAsync(100)
    await entered
    try {
      expect(await store.get('healthy', healthy.taskId)).toHaveProperty('status', 'working')
      expect(await store.commands('healthy')).toHaveLength(1)
    } finally {
      release()
      await maintenance
    }
  })
})
