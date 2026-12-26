import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, test, vi } from 'vitest'
import { ConfigStore } from './store'

const roots: string[] = []
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridgeweb-credential-'))
  roots.push(root)
  return { root, file: path.join(root, 'open-claude-bridge-config.json') }
}
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

test('announces every change of the history list, and nothing else', () => {
  const store = new ConfigStore(fixture().root)
  const heard: string[][] = []
  const stop = store.history.onDidChange(() => heard.push(store.getSavedSessions().map(({ label }) => label)))
  const chat = (conversationId: string, label: string) =>
    ({ conversationId, label, cwd: '/w', folderName: 'w', model: '', lastActivity: '2026-12-26' })
  store.addSavedSession(chat('a', 'First'))
  store.addSavedSession(chat('b', 'Second'))
  store.addSavedSession(chat('a', 'Renamed'))
  store.addSavedSession(chat('c', 'Continued'), 'b')
  store.setLayout({ sidebarWidth: 300 })
  store.removeSavedSession('unknown')
  store.removeSavedSession('a')
  store.set({ ...store.get(), cwd: '/elsewhere' })
  store.set({ ...store.get(), token: 'synthetic-other' })
  stop()
  store.addSavedSession(chat('d', 'Unheard'))
  expect(heard).toEqual([['First'], ['Second', 'First'], ['Renamed', 'Second'], ['Continued', 'Renamed'], ['Continued'], []])
})

test('memory credential survives every store mutation but never enters atomic disk writes', () => {
  const { root, file } = fixture()
  const store = new ConfigStore(root, false)
  const credential = 'synthetic-memory-only-token'
  const writes = vi.spyOn(fs, 'writeFileSync')
  store.set({ serverUrl: 'ws://fixture.invalid', token: credential, cwd: root })
  store.setLayout({ sidebarWidth: 321 })
  store.setNotifications({ backgroundToasts: false })
  store.setTerminalPrefs({ useConptyDll: true })
  store.setBasePrompt('standing instruction')
  store.addSavedSession({ conversationId: 'fixture', cwd: root, label: 'Fixture', folderName: 'test',
    model: 'fixture-model', lastActivity: '2026-11-09' })
  expect(store.getSavedSessions()).toHaveLength(1)
  store.removeSavedSession('fixture')
  expect(store.get().token).toBe(credential)
  expect(store.getBasePrompt()).toBe('standing instruction')
  expect(writes.mock.calls).toHaveLength(7)
  for (const [, content] of writes.mock.calls) {
    expect(String(content).includes(credential)).toBe(false)
    expect(JSON.parse(String(content)).config.token).toBe('')
  }
  const reopened = new ConfigStore(root, false)
  expect(reopened.get().token).toBe('')
  expect(reopened.getLayout().sidebarWidth).toBe(321)
  reopened.set({ ...reopened.get(), token: credential })
  expect(reopened.getBasePrompt()).toBe('standing instruction')
  expect(fs.readdirSync(root)).toEqual([path.basename(file)])
})

test('memory mode ignores stale disk credentials and never imports desktop migration data', () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ config: { serverUrl: 'ws://old.invalid', token: 'synthetic-old-token' } }))
  vi.stubEnv('APPDATA', root)
  const reads = vi.spyOn(fs, 'readFileSync')
  const store = new ConfigStore(root, false)
  expect(store.get().token).toBe('')
  store.migrateFromElectron()
  expect(reads.mock.calls.map(([target]) => target)).toEqual([file])
  store.setLayout({ filePanelVisible: true })
  expect(fs.readFileSync(file, 'utf8').includes('synthetic-old-token')).toBe(false)
})

test('a config saved with the removed hideSystemLines setting opens and keeps its other values', () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ layout: { hideSystemLines: false, sidebarWidth: 321, turnSteps: 'expanded' } }))
  const store = new ConfigStore(root)
  expect(store.getLayout()).toMatchObject({ sidebarWidth: 321, turnSteps: 'expanded' })
  store.setLayout({ sidebarWidth: 400 })
  expect(new ConfigStore(root).getLayout()).toMatchObject({ sidebarWidth: 400, turnSteps: 'expanded' })
})

test('failed atomic rename cannot leave a credential in a temporary config', () => {
  const { root } = fixture()
  const store = new ConfigStore(root, false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs, 'renameSync').mockImplementation(() => { throw new Error('synthetic write failure') })
  const connection = { serverUrl: 'ws://fixture.invalid', token: 'synthetic-temporary-token' }
  expect(() => store.set(connection)).toThrow('synthetic write failure')
  store.useStarted(connection)
  expect(store.get().token).toBe('synthetic-temporary-token')
  expect(fs.readdirSync(root)).toEqual([])
})

test('desktop default retains existing persisted credential behavior', () => {
  const { root } = fixture()
  const store = new ConfigStore(root)
  store.set({ serverUrl: 'ws://fixture.invalid', token: 'synthetic-desktop-token' })
  expect(new ConfigStore(root).get().token).toBe('synthetic-desktop-token')
})

test('saved chats claim no message count that nothing counted, also from older stored entries', () => {
  const { root, file } = fixture()
  const stored = { conversationId: 'older', cwd: root, label: 'Older', folderName: 'test', model: 'm', lastActivity: '2026-12-01' }
  fs.writeFileSync(file, JSON.stringify({ config: { serverUrl: 'ws://fixture.invalid', token: '' },
    savedSessionsByToken: { 'no-token': [{ ...stored, messageCount: 0 }] } }))
  const store = new ConfigStore(root)
  expect(store.getSavedSessions()).toEqual([stored])
  store.addSavedSession({ ...stored, conversationId: 'newer' })
  expect(store.getSavedSessions().map(s => 'messageCount' in s)).toEqual([false, false])
})

test('notification preferences accept only booleans and persist no unrelated fields', () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ notifications: { backgroundToasts: 'false', unknown: true } }))
  const store = new ConfigStore(root)
  expect(store.getNotifications()).toEqual({ backgroundToasts: true })
  const writes = vi.spyOn(fs, 'writeFileSync')
  store.setNotifications({ backgroundToasts: 'false' } as never)
  store.setNotifications({})
  expect(writes).not.toHaveBeenCalled()
  const patch = { backgroundToasts: false, unknown: true }
  store.setNotifications(patch)
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).notifications).toEqual({ backgroundToasts: false })
  expect(new ConfigStore(root).getNotifications().backgroundToasts).toBe(false)
})
