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
afterEach(() => {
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
  store.setBasePrompt('again')
  expect(asideOf(name)).toHaveLength(1)
  expect(fs.readFileSync(path.join(dir, asideOf(name)[0]!), 'utf8')).toBe(damaged)
  expect(new ConfigStore(dir).getLayout()).toEqual({ sidebarWidth: 300 })
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
  expect(notices.showWarningMessage.mock.calls[0]![0]).toContain('Enter the server address and the token again')
})

it('saves nothing over an unreadable file that cannot be moved', () => {
  const file = path.join(dir, 'open-claude-bridge-config.json')
  fs.writeFileSync(file, '{')
  const rename = vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('locked') })
  const store = new ConfigStore(dir)
  store.setLayout({ sidebarWidth: 300 })
  expect(fs.readFileSync(file, 'utf8')).toBe('{')
  rename.mockRestore()
  store.setLayout({ sidebarWidth: 310 })
  expect(new ConfigStore(dir).getLayout()).toEqual({ sidebarWidth: 310 })
  expect(asideOf('open-claude-bridge-config.json')).toHaveLength(1)
})

it('says nothing about a file that is not there yet', async () => {
  new ConfigStore(dir)
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
})

it('uploads nothing when the choice about the upload cannot be read, until the user chooses again', () => {
  bindHomeSyncStore(fileHomeSyncStore(dir))
  expect(homeSyncSettings().enabled).toBe(true)
  saveHomeSyncSettings({ enabled: false, off: ['plugins'], noticeShown: true })
  expect(homeSyncSettings()).toMatchObject({ enabled: false, off: ['plugins'] })
  fs.writeFileSync(path.join(dir, 'home-sync.json'), '{"homeSync": {"enabl')
  expect(homeSyncSettings().enabled).toBe(false)
  expect(homeSyncSettings().enabled).toBe(false)
  expect(asideOf('home-sync.json')).toHaveLength(1)
  saveHomeSyncSettings({ enabled: true, off: [], noticeShown: true })
  expect(homeSyncSettings().enabled).toBe(true)
})

it('leaves a damaged file in its place for every reader and the next start, until a change replaces it', async () => {
  const file = path.join(dir, 'own.json')
  fs.writeFileSync(file, '{"half')
  const own = new SettingsFile(file, 'Add it again.')
  expect([own.read(), own.read(), new SettingsFile(file, 'Add it again.').read()]).toEqual(['unreadable', 'unreadable', 'unreadable'])
  expect(asideOf('own.json')).toEqual([])
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledTimes(2))
  own.save({ a: 1 })
  expect(own.read()).toEqual({ a: 1 })
  expect(fs.readFileSync(path.join(dir, asideOf('own.json')[0]!), 'utf8')).toBe('{"half')
})

it('takes a file repaired by hand, with a byte order mark, as it is', () => {
  const file = path.join(dir, 'own.json')
  fs.writeFileSync(file, '{"half')
  const own = new SettingsFile(file, 'Add it again.')
  own.read()
  fs.writeFileSync(file, '\uFEFF{"a":1}')
  expect(own.read()).toEqual({ a: 1 })
  own.save({ a: 2 })
  expect(asideOf('own.json')).toEqual([])
})
