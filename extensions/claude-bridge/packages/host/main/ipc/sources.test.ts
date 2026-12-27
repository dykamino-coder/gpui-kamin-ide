import { beforeEach, expect, it, vi } from 'vitest'
import { onPluginState } from '../plugins/plugin-state'
import { registerSourcesIPC } from './sources'

const { handlers, take, giveUp } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(), take: vi.fn(), giveUp: vi.fn(),
}))
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => Promise<unknown>) => handlers.set(name, handler) },
}))
vi.mock('../sources/offer', () => ({ giveUp, offerFrom: vi.fn(), putOff: vi.fn() }))
vi.mock('../sources/transfer', () => ({ takeFromSource: take, listSource: vi.fn(), foundSources: vi.fn() }))

const reload = vi.fn(async () => {})
const bring = () => handlers.get('sources:take')!({ sender: {} }, 'claude', ['plugin/a'])
beforeEach(() => {
  take.mockReset()
  reload.mockReset()
  registerSourcesIPC(reload)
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
  await expect(handlers.get('sources:leave')!({}, 'claude', ['hook/a'])).rejects.toThrow('Bridge has no access to /k/sources.json. EACCES: permission denied')
  expect(reload).not.toHaveBeenCalled()
})

it('does not keep the page waiting for connectors that start', async () => {
  take.mockResolvedValue({ brought: ['connector/slow'], failed: [] })
  reload.mockReturnValue(new Promise<void>(() => {}))
  expect(await bring()).toEqual({ brought: ['connector/slow'], failed: [] })
})
