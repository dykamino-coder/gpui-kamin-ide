import { forStorage, forTabs } from './reading-layout'
import { flushStateWrites } from '../../state-writer'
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
afterEach(async () => {
  await flushStateWrites()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

test('announces every change of the history list, and nothing else', async () => {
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
  await flushStateWrites()
  store.removeSavedSession('unknown')
  store.removeSavedSession('a')
  await store.set({ ...store.get(), cwd: '/elsewhere' })
  await store.set({ ...store.get(), token: 'synthetic-other' })
  stop()
  store.addSavedSession(chat('d', 'Unheard'))
  expect(heard).toEqual([['First'], ['Second', 'First'], ['Renamed', 'Second'], ['Continued', 'Renamed'], ['Continued'], []])
})

test('keeps every chat of the history', async () => {
  const { root } = fixture()
  const store = new ConfigStore(root)
  for (let i = 0; i < 120; i++)
    store.addSavedSession({ conversationId: `c${i}`, label: `Chat ${i}`, cwd: '/w', folderName: 'w', model: '', lastActivity: '2026-12-26' })
  await flushStateWrites()
  const saved = new ConfigStore(root).getSavedSessions()
  expect([saved.length, saved[0]?.conversationId, saved.at(-1)?.conversationId]).toEqual([120, 'c119', 'c0'])
})

test('memory credential survives every store mutation but never enters atomic disk writes', async () => {
  const { root, file } = fixture()
  const store = new ConfigStore(root, false)
  const credential = 'synthetic-memory-only-token'
  const snapshots: string[] = []
  const rename = fs.promises.rename
  vi.spyOn(fs.promises, 'rename').mockImplementation(async (from, to) => {
    snapshots.push(await fs.promises.readFile(from, 'utf8'))
    await rename(from, to)
  })
  await store.set({ serverUrl: 'ws://fixture.invalid', token: credential, cwd: root })
  store.setLayout({ sidebarWidth: 321 })
  await flushStateWrites()
  store.setNotifications({ backgroundToasts: false })
  await flushStateWrites()
  store.setBasePrompt('standing instruction')
  await flushStateWrites()
  store.addSavedSession({ conversationId: 'fixture', cwd: root, label: 'Fixture', folderName: 'test',
    model: 'fixture-model', lastActivity: '2026-11-09' })
  expect(store.getSavedSessions()).toHaveLength(1)
  store.removeSavedSession('fixture')
  expect(store.get().token).toBe(credential)
  expect(store.getBasePrompt()).toBe('standing instruction')
  await flushStateWrites()
  expect(snapshots).toHaveLength(5)
  for (const content of snapshots) {
    expect(String(content).includes(credential)).toBe(false)
    expect(JSON.parse(String(content)).config.token).toBe('')
  }
  const reopened = new ConfigStore(root, false)
  expect(reopened.get().token).toBe('')
  expect(reopened.getLayout().sidebarWidth).toBe(321)
  await reopened.set({ ...reopened.get(), token: credential })
  expect(reopened.getBasePrompt()).toBe('standing instruction')
  expect(fs.readdirSync(root)).toEqual([path.basename(file)])
})

test('memory mode ignores stale disk credentials and never imports desktop migration data', async () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ config: { serverUrl: 'ws://old.invalid', token: 'synthetic-old-token' } }))
  vi.stubEnv('APPDATA', root)
  const reads = vi.spyOn(fs, 'readFileSync')
  const store = new ConfigStore(root, false)
  expect(store.get().token).toBe('')
  store.migrateFromElectron()
  expect(reads.mock.calls.map(([target]) => target)).toEqual([file])
  expect(await store.setLayout({ filePanelVisible: true })).toBe(true)
  expect(fs.readFileSync(file, 'utf8').includes('synthetic-old-token')).toBe(false)
})

test('a config saved with the removed hideSystemLines setting opens and keeps its other values', async () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ layout: { hideSystemLines: false, sidebarWidth: 321, turnSteps: 'expanded' } }))
  const store = new ConfigStore(root)
  expect(store.getLayout()).toMatchObject({ sidebarWidth: 321, turnSteps: 'expanded' })
  store.setLayout({ sidebarWidth: 400 })
  await flushStateWrites()
  expect(new ConfigStore(root).getLayout()).toMatchObject({ sidebarWidth: 400, turnSteps: 'expanded' })
})

test('failed atomic rename cannot leave a credential in a temporary config', async () => {
  const { root } = fixture()
  const store = new ConfigStore(root, false)
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(fs.promises, 'rename').mockImplementation(() => { throw new Error('synthetic write failure') })
  const connection = { serverUrl: 'ws://fixture.invalid', token: 'synthetic-temporary-token' }
  await expect(store.set(connection)).rejects.toThrow('synthetic write failure')
  store.useStarted(connection)
  await flushStateWrites()
  expect(store.get().token).toBe('synthetic-temporary-token')
  expect(fs.readdirSync(root)).toEqual([])
})

test('desktop default retains existing persisted credential behavior', async () => {
  const { root } = fixture()
  const store = new ConfigStore(root)
  await store.set({ serverUrl: 'ws://fixture.invalid', token: 'synthetic-desktop-token' })
  expect(new ConfigStore(root).get().token).toBe('synthetic-desktop-token')
})

test('saved chats claim no message count that nothing counted, also from older stored entries', async () => {
  const { root, file } = fixture()
  const stored = { conversationId: 'older', cwd: root, label: 'Older', folderName: 'test', model: 'm', lastActivity: '2026-12-01' }
  fs.writeFileSync(file, JSON.stringify({ config: { serverUrl: 'ws://fixture.invalid', token: '' },
    savedSessionsByToken: { 'no-token': [{ ...stored, messageCount: 0 }] } }))
  const store = new ConfigStore(root)
  expect(store.getSavedSessions()).toEqual([stored])
  store.addSavedSession({ ...stored, conversationId: 'newer' })
  expect(store.getSavedSessions().map(s => 'messageCount' in s)).toEqual([false, false])
})

test('notification preferences accept only booleans and persist no unrelated fields', async () => {
  const { root, file } = fixture()
  fs.writeFileSync(file, JSON.stringify({ notifications: { backgroundToasts: 'false', unknown: true } }))
  const store = new ConfigStore(root)
  expect(store.getNotifications()).toEqual({ backgroundToasts: true })
  const writes = vi.spyOn(fs.promises, 'rename')
  store.setNotifications({ backgroundToasts: 'false' } as never)
  await flushStateWrites()
  store.setNotifications({})
  await flushStateWrites()
  expect(writes).not.toHaveBeenCalled()
  const patch = { backgroundToasts: false, unknown: true }
  store.setNotifications(patch)
  await flushStateWrites()
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).notifications).toEqual({ backgroundToasts: false })
  expect(new ConfigStore(root).getNotifications().backgroundToasts).toBe(false)
})

test('reading changes from separate pages merge on disk and stay with their account', async () => {
  const { root } = fixture()
  const store = new ConfigStore(root)
  const place = { atBottom: false, changedAt: 20, scrollTop: 12, anchor: { key: 'a', offset: -3 } }
  const key = JSON.stringify(['one', 'row', 'thinking-1'])
  await store.setLayout({ reading: { places: [['one', place]], steps: [[key, false]] } })
  await store.setLayout({ reading: { places: [['two', place]] } })
  await store.setLayout({ reading: { places: [['one', { ...place, changedAt: 10, scrollTop: 50 }]] } })
  const reopened = new ConfigStore(root)
  const places = [['one', place], ['two', place]]
  expect(reopened.getLayout().reading).toEqual({ places, steps: [[key, false]] })
  await reopened.setLayout({ turnSteps: 'expanded' })
  expect(reopened.getLayout().reading).toEqual({ places, steps: [] })
  await reopened.set({ ...reopened.get(), token: 'other-fixture' })
  expect(reopened.getLayout().reading).toBeUndefined()
})

test('a restarted desktop gets its own conversation under the new tab ID', () => {
  const place = { atBottom: false, scrollTop: 98 }
  const key = (id: string) => JSON.stringify([id, 'same-row', null])
  const saved = forStorage({ reading: { places: [['old', place]], steps: [[key('old'), true]] } },
    id => ({ id, conversationId: 'kept' }))
  const tabs = [{ id: 'old', conversationId: 'other' }, { id: 'new', conversationId: 'kept' }]
  expect(forTabs(saved, tabs).reading).toEqual({ places: [['new', place]], steps: [[key('new'), true]] })
})

test('a reused tab receives neither temporary choices nor a delayed position owned by another chat', () => {
  const place = { scrollTop: 81, atBottom: false }
  const tab = { id: 'T', conversationId: 'B' }
  const saved = forStorage({ reading: {
    places: [['chat:A', place], ['tab:T', place]],
    steps: [[JSON.stringify(['T', 'same', null]), true]],
  } }, () => ({ id: 'T' }))
  expect(forTabs(saved, [tab]).reading).toEqual({ places: [], steps: [] })
  expect(forTabs(saved, [tab, { id: 'new', conversationId: 'A' }]).reading?.places).toEqual([['new', place]])
})

test('tab choices captured before confirmation stay unbound even when received after it', () => {
  const owner = { id: 'T', conversationId: 'B' }
  const key = (part: string | null) => JSON.stringify(['tab:T', 'same', part])
  const saved = forStorage({ reading: {
    steps: [[key(null), true], [key('thinking-0'), false]],
  } }, () => owner)
  const reply = forTabs(saved, [owner], true)
  expect(reply.reading?.steps).toEqual([])
  owner.conversationId = 'C'
  expect(reply.reading?.owners).toEqual([{ id: 'T', conversationId: 'B' }])
  expect(forTabs(saved, [{ id: 'T' }]).reading?.steps).toHaveLength(2)
})
