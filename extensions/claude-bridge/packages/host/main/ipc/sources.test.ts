import { beforeEach, expect, it, vi } from 'vitest'
import type { SourceProgress } from '@kamin/bridge-contracts/extension-source'
import { onPluginState } from '../plugins/plugin-state'
import { listSource } from '../sources/transfer'
import { registerSourcesIPC } from './sources'

const { handlers, take, giveUp, putOff, offerFrom } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(), take: vi.fn(), giveUp: vi.fn(), putOff: vi.fn(), offerFrom: vi.fn(async () => ({ left: 3 })),
}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) },
}))
vi.mock('../sources/offer', () => ({ giveUp, offerFrom, putOff }))
vi.mock('../sources/transfer', () => ({ takeFromSource: take, listSource: vi.fn(async () => ({ source: 'claude', items: [], unreadable: [] })), foundSources: vi.fn() }))

const reload = vi.fn(async () => {})
const tell = vi.fn<(at: SourceProgress) => void>()
const call = (name: string, ...args: unknown[]) => handlers.get(`sources:${name}`)!({ sender: {} }, 'claude', ...args)
const operation = 'import-a'
const revisions = { 'plugin/a': 'reviewed' }
const bring = () => call('take', ['plugin/a'], { operation, revisions })
beforeEach(() => {
  take.mockReset()
  reload.mockReset()
  tell.mockReset()
  registerSourcesIPC({ reload, tell })
})

it('asks older clients to refresh before importing anything', async () => {
  await expect(call('take', ['plugin/a'])).rejects.toThrow('Refresh the source')
  expect(take).not.toHaveBeenCalled()
})

it('puts what was brought to work, also when a part of it failed', async () => {
  const changed = vi.fn()
  const stop = onPluginState(changed)
  const result = { brought: [], failed: [{ key: 'plugin/a', name: 'a', error: 'disk is full' }] }
  take.mockResolvedValue(result)
  expect(await bring()).toBe(result)
  expect(reload).toHaveBeenCalledTimes(1)
  take.mockRejectedValue(new Error('busy'))
  await expect(bring()).rejects.toThrow('busy')
  expect(reload).toHaveBeenCalledTimes(2)
  expect(changed).toHaveBeenCalledTimes(2)
  stop()
})

it('does not pair a new receipt with a directory read that started before the copy', async () => {
  const result = { brought: ['plugin/a'], failed: [] }
  take.mockResolvedValueOnce(result)
  vi.mocked(listSource).mockImplementationOnce(async () => {
    await bring()
    return { source: 'claude', items: [{ key: 'plugin/a', name: 'a', kind: 'plugin', state: 'new' }], unreadable: [] }
  })
  expect(await call('list')).toMatchObject({ items: [], receipt: { operation, result } })
})

it('lets the chats go on at once when what failed is given up', async () => {
  let release!: () => void
  giveUp.mockReturnValueOnce(new Promise<void>(resolve => { release = resolve }))
  const reply = handlers.get('sources:leave')!({}, 'claude', ['hook/a'])
  expect(reload).not.toHaveBeenCalled()
  release()
  await reply
  expect(giveUp).toHaveBeenCalledWith('claude', ['hook/a'])
  expect(reload).toHaveBeenCalledTimes(1)
})

it('says in words why nothing could be given up', async () => {
  giveUp.mockRejectedValueOnce(Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES', path: '/k/sources.json' }))
  await expect(handlers.get('sources:leave')!({}, 'claude', ['hook/a'])).rejects.toThrow('KBridge has no access to /k/sources.json. EACCES: permission denied')
  expect(reload).not.toHaveBeenCalled()
})

it('does not keep the page waiting for connectors that start', async () => {
  take.mockResolvedValue({ brought: ['connector/slow'], failed: [] })
  reload.mockReturnValue(new Promise<void>(() => {}))
  expect(await bring()).toEqual({ brought: ['connector/slow'], failed: [] })
})

it('is one transfer for every page: each sees how far it is, and none begins a second', async () => {
  let end!: (result: unknown) => void
  let step!: (at: SourceProgress) => void
  take.mockImplementation((_source, _keys, progress) => { step = progress; return new Promise(resolve => { end = resolve }) })
  const first = bring()
  const at = { source: 'claude', operation, done: 0, total: 1, name: 'a', part: 0.5 } as const
  step(at)
  expect(await call('list')).toMatchObject({ running: at })
  expect(await call('offer')).toEqual({ left: 0, running: at })
  await expect(bring()).rejects.toThrow('Things are being brought already.')
  expect(take).toHaveBeenCalledTimes(1)
  const result = { brought: ['plugin/a'], failed: [] }
  end(result)
  expect(await first).toBe(result)
  expect(take).toHaveBeenCalledWith('claude', ['plugin/a'], expect.any(Function), revisions)
  expect(await call('list')).toMatchObject({ receipt: { operation, result } })
  expect(tell.mock.calls.map(([told]) => told)).toEqual([
    { source: 'claude', operation, done: 0, total: 1, name: '' }, at, { ...at, name: '', result },
  ])
  expect(await call('list')).not.toHaveProperty('running')
  expect(await call('offer')).toEqual({ left: 3 })
})

it('tells every page why a transfer did not run, and lets the next one begin', async () => {
  take.mockRejectedValueOnce(new Error('busy')).mockResolvedValue({ brought: [], failed: [] })
  await expect(bring()).rejects.toThrow('busy')
  expect(tell).toHaveBeenLastCalledWith({ source: 'claude', operation, done: 0, total: 1, name: '', error: 'busy' })
  await expect(bring()).resolves.toEqual({ brought: [], failed: [] })
})

it('is not offered by another page while it is being put off', async () => {
  let done!: () => void
  putOff.mockReturnValueOnce(new Promise<void>(resolve => { done = resolve }))
  const leaving = call('put-off')
  expect(await call('offer')).toEqual({ left: 0 })
  done()
  await leaving
  expect(await call('offer')).toEqual({ left: 3 })
})
