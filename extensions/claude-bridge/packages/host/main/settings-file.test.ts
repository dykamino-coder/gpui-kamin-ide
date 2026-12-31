import { enqueueState, flushStateWrites, jsonChunks } from '../state-writer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const notices = vi.hoisted(() => ({ showWarningMessage: vi.fn(async (_text: string) => undefined) }))
vi.mock('../human-window', () => ({ humanWindow: notices }))
import { ConfigStore } from './config/store'
import { SettingsFile } from './settings-file'
import { bindHomeSyncStore, fileHomeSyncStore, homeSyncSettings, saveHomeSyncSettings } from './sync/home-sync'

let dir: string
const asideOf = (name: string) => fs.readdirSync(dir).filter(file => file.startsWith(`${name}.unreadable-`))
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'settings-file-'))
  notices.showWarningMessage.mockClear()
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  await flushStateWrites()
  bindHomeSyncStore(null)
  vi.restoreAllMocks()
  fs.rmSync(dir, { recursive: true, force: true })
})

it('keeps a damaged connection file instead of saving defaults over it, and says so once', async () => {
  const name = 'open-claude-bridge-config.json', file = path.join(dir, name)
  const damaged = '{"config": {"serverUrl": "ws://fixture.invalid", "token": "synthetic'
  fs.writeFileSync(file, damaged)
  const store = new ConfigStore(dir)
  store.setLayout({ sidebarWidth: 300 })
  await flushStateWrites()
  store.setBasePrompt('again')
  await flushStateWrites()
  expect(asideOf(name)).toHaveLength(1)
  expect(fs.readFileSync(path.join(dir, asideOf(name)[0]!), 'utf8')).toBe(damaged)
  expect(new ConfigStore(dir).getLayout()).toEqual({ sidebarWidth: 300 })
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
  expect(notices.showWarningMessage.mock.calls[0]![0]).toContain('Enter the server address and the token again')
})

it('saves nothing over an unreadable file that cannot be moved', async () => {
  const file = path.join(dir, 'open-claude-bridge-config.json')
  fs.writeFileSync(file, '{')
  const rename = vi.spyOn(fs.promises, 'rename').mockImplementation(() => { throw new Error('locked') })
  const store = new ConfigStore(dir)
  store.setLayout({ sidebarWidth: 300 })
  await flushStateWrites()
  expect(fs.readFileSync(file, 'utf8')).toBe('{')
  rename.mockRestore()
  store.setLayout({ sidebarWidth: 310 })
  await flushStateWrites()
  expect(new ConfigStore(dir).getLayout()).toEqual({ sidebarWidth: 310 })
  expect(asideOf('open-claude-bridge-config.json')).toHaveLength(1)
})

it('says nothing about a file that is not there yet', async () => {
  new ConfigStore(dir)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
})

it('uploads nothing when the choice about the upload cannot be read, until the user chooses again', async () => {
  bindHomeSyncStore(fileHomeSyncStore(dir))
  expect(homeSyncSettings().enabled).toBe(true)
  saveHomeSyncSettings({ enabled: false, off: ['plugins'], noticeShown: true })
  await flushStateWrites()
  expect(homeSyncSettings()).toMatchObject({ enabled: false, off: ['plugins'] })
  fs.writeFileSync(path.join(dir, 'home-sync.json'), '{"homeSync": {"enabl')
  expect(homeSyncSettings().enabled).toBe(false)
  expect(homeSyncSettings().enabled).toBe(false)
  await flushStateWrites()
  expect(asideOf('home-sync.json')).toHaveLength(1)
  saveHomeSyncSettings({ enabled: true, off: [], noticeShown: true })
  await flushStateWrites()
  expect(homeSyncSettings().enabled).toBe(true)
})

it('leaves a damaged file in its place for every reader and the next start, until a change replaces it', async () => {
  const file = path.join(dir, 'own.json')
  fs.writeFileSync(file, '{"half')
  const own = new SettingsFile(file, 'Add it again.')
  expect([own.read(), own.read(), new SettingsFile(file, 'Add it again.').read()]).toEqual(['unreadable', 'unreadable', 'unreadable'])
  expect(asideOf('own.json')).toEqual([])
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledTimes(2))
  await own.write({ a: 1 })
  expect(own.read()).toEqual({ a: 1 })
  expect(fs.readFileSync(path.join(dir, asideOf('own.json')[0]!), 'utf8')).toBe('{"half')
})

it('takes a file repaired by hand, with a byte order mark, as it is', async () => {
  const file = path.join(dir, 'own.json')
  fs.writeFileSync(file, '{"half')
  const own = new SettingsFile(file, 'Add it again.')
  own.read()
  fs.writeFileSync(file, '\uFEFF{"a":1}')
  expect(own.read()).toEqual({ a: 1 })
  await own.write({ a: 2 })
  expect(asideOf('own.json')).toEqual([])
})

it('shares pending commits, preserves barriers, and drains new work after a failed write', async () => {
  const log: number[] = []
  const file = 'synthetic-file'
  let release!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const first = enqueueState(file, async () => { log.push(1); await wait }, 'same')
  await Promise.resolve()
  const add = (n: number, group?: string) => enqueueState(file, async () => { log.push(n) }, group)
  const second = add(2, 'same')
  const third = add(3, 'same')
  expect(second).toBe(third)
  const failed = enqueueState(file, async () => { throw new Error('fixture') })
  const last = add(4, 'same')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    expect(await flushStateWrites(5)).toBe(false)
    expect(log).toEqual([1])
  } finally {
    release()
    warn.mockRestore()
  }
  await expect(failed).rejects.toThrow('fixture')
  await Promise.all([first, second, third, last])
  expect(await flushStateWrites()).toBe(true)
  expect(log).toEqual([1, 3, 4])
})

it('yields between chunks without changing escaped text, astral characters or JSON shape', async () => {
  const data = { records: [{ text: 'x'.repeat(16383) + '🚀' + '\n'.repeat(200000), dropped: undefined }],
    array: [undefined, true, 1, null, {}, []] }
  for (const pretty of [false, true]) {
    let yielded = false
    setImmediate(() => { yielded = true })
    let result = ''
    for await (const chunk of jsonChunks(data, pretty)) result += chunk
    expect(yielded).toBe(true)
    expect(result).toBe(JSON.stringify(data, null, pretty ? 2 : 0))
  }
})

it('a config already streaming keeps its nested values across a later edit', async () => {
  const store = new ConfigStore(dir)
  const entry = { label: 'Before', cwd: '/work', folderName: 'work', conversationId: 'one', model: '', lastActivity: '' }
  const open = fs.promises.open
  let changed = false
  vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
    const handle = await open(...args)
    if (args[1] === 'wx') {
      const write = handle.writeFile.bind(handle)
      handle.writeFile = async data => {
        const stream = data as AsyncIterable<string>
        await write((async function* () {
          for await (const chunk of stream) {
            yield chunk
            entry.label = 'After'
            changed = true
          }
        })())
      }
    }
    return handle
  })
  store.addSavedSession(entry)
  store.addSavedSession({ ...entry, conversationId: 'two', label: 'x'.repeat(200000) })
  await flushStateWrites()
  expect(changed).toBe(true)
  expect(new ConfigStore(dir).getSavedSessions()[1]?.label).toBe('Before')
})

it('does not overwrite a repair made while automatic recovery waits for the file queue', async () => {
  const file = path.join(dir, 'recover.json')
  fs.writeFileSync(file, '{')
  const own = new SettingsFile(file, 'No entries.', true, () => ({ value: { rebuilt: true } }))
  let release!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const held = enqueueState(file, () => gate)
  try {
    expect(own.read()).toEqual({ rebuilt: true })
    fs.writeFileSync(file, JSON.stringify({ repaired: true }))
  } finally { release() }
  await held
  await flushStateWrites()
  expect(own.read()).toEqual({ repaired: true })
  expect(asideOf('recover.json')).toEqual([])
})

it('does not save startup defaults over a temporarily locked configuration', async () => {
  const name = 'open-claude-bridge-config.json'
  const file = path.join(dir, name)
  const raw = '{"layout":{"sidebarWidth":439}}'
  fs.writeFileSync(file, raw)
  const read = fs.readFileSync
  const busy = vi.spyOn(fs, 'readFileSync').mockImplementation((name, options) => {
    if (name === file) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return read(name, options)
  })
  const opening = ConfigStore.open(dir)
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
  const store = await opening
  busy.mockRestore()
  expect(store.firstUse).toBe(false)
  store.setLayout({ sidebarWidth: 310 })
  await flushStateWrites()
  expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  expect(asideOf(name)).toEqual([])
  expect(new ConfigStore(dir).getLayout().sidebarWidth).toBe(439)
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
})

it('blocks upload during a read error without persisting defaults over the upload choices', async () => {
  const name = 'home-sync.json'
  const file = path.join(dir, name)
  const raw = '{"homeSync":{"enabled":true,"off":["plugins"]}}'
  fs.writeFileSync(file, raw)
  bindHomeSyncStore(fileHomeSyncStore(dir))
  vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => { throw Object.assign(new Error('denied'), { code: 'EACCES' }) })
  expect(homeSyncSettings().enabled).toBe(false)
  await flushStateWrites()
  expect(fs.readFileSync(file, 'utf8')).toBe(raw)
  expect(asideOf(name)).toEqual([])
  expect(homeSyncSettings()).toMatchObject({ enabled: true, off: ['plugins'] })
})

it.skipIf(process.platform !== 'win32')('opens the saved connection before an edit made during a short lock', async () => {
  const file = path.join(dir, 'open-claude-bridge-config.json')
  const config = { serverUrl: 'ws://fixture.invalid', token: 'synthetic' }
  fs.writeFileSync(file, JSON.stringify({ config, layout: { sidebarWidth: 439 } }))
  const read = fs.readFileSync
  let attempts = 0
  vi.spyOn(fs, 'readFileSync').mockImplementation((name, options) => {
    if (name === file && ++attempts <= 4) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    return read(name, options)
  })
  const opening = ConfigStore.open(dir)
  const edit = opening.then(store => store.setNotifications({ backgroundToasts: false }))
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
  expect((await opening).firstUse).toBe(false)
  expect(attempts).toBe(5)
  expect(await edit).toBe(true)
  expect(JSON.parse(read(file, 'utf8'))).toMatchObject({
    config, layout: { sidebarWidth: 439 }, notifications: { backgroundToasts: false },
  })
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
})
