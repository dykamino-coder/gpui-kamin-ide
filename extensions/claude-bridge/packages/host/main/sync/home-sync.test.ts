// The user's choice about the upload of ~/.kbridge holds on every upload path
// (user and project scope), and the user is told what is sent, where, and
// when it fails.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const notices = vi.hoisted(() => ({
  showInformationMessage: vi.fn(async (..._args: unknown[]): Promise<string | undefined> => undefined),
  showWarningMessage: vi.fn(async (..._args: unknown[]) => undefined),
}))
vi.mock('../../human-window', () => ({ humanWindow: notices }))
vi.mock('./plugin-snapshot', () => ({ buildPluginSnapshots: async () => ({ demo: { files: {} } }) }))
vi.mock('./plugin-hooks', async (original) => ({
  ...await original<typeof import('./plugin-hooks')>(),
  scopedToolHookPlugins: async () => [{ id: 'demo' }],
}))

import { clearFileCache } from '../utils/file-read-cache'
import { homeSyncSettings, type HomeSyncStore } from './home-sync'
import { bindHomeSync, homeSyncView, setHomeSync } from './home-sync-control'
import { resetSyncTimers, syncProjectData, syncUserData } from './sync-client'
import { syncTarget } from './sync-publication'

const base = syncTarget('wss://bridge.example:8443', 'secret').base

let root: string
let saved: Record<string, unknown>
let requests: { url: string; method: string; body?: any }[]
let status: number

const store: HomeSyncStore & { get: () => { serverUrl: string; token: string } } = {
  get: () => ({ serverUrl: 'wss://bridge.example:8443', token: 'secret' }),
  section: key => saved[key],
  setSection: (key, value) => { saved[key] = value },
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-sync-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  for (const base of [path.join(root, '.kbridge'), path.join(root, 'project/.claude')]) {
    for (const [file, text] of [['agents/a.md', 'agent'], ['commands/c.md', 'command'], ['rules/r.md', 'rule'],
      ['skills/s/SKILL.md', 'skill'], ['CLAUDE.md', 'instructions'], ['settings.json', '{}']]) {
      fs.mkdirSync(path.dirname(path.join(base, file)), { recursive: true })
      fs.writeFileSync(path.join(base, file), text)
    }
  }
  saved = {}
  requests = []
  status = 200
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: { method: string; body?: string }) => {
    requests.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined })
    return { ok: status < 400, status, text: async () => 'refused', json: async () => ({}) }
  }))
  resetSyncTimers()
  clearFileCache()
  bindHomeSync({ configStore: store, settings: store, getProjectPaths: () => [path.join(root, 'project')] })
})

afterEach(() => {
  bindHomeSync(null)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  notices.showInformationMessage.mockClear()
  notices.showWarningMessage.mockClear()
  fs.rmSync(root, { recursive: true, force: true })
})

it('explains once, before the first upload, what is sent and to which server', async () => {
  await syncUserData('wss://bridge.example:8443', 'secret')
  resetSyncTimers()
  await syncUserData('wss://bridge.example:8443', 'secret')
  expect(notices.showInformationMessage).toHaveBeenCalledTimes(1)
  const [text, action] = notices.showInformationMessage.mock.calls[0]!
  expect(text).toContain('bridge.example:8443')
  for (const category of ['Agents', 'Skills', 'Commands', 'Rules', 'CLAUDE.md', 'Hooks', 'Plugins'])
    expect(text).toContain(category)
  expect(text).toContain('Keys and sign-ins of Bridge stay on this computer')
  expect(text).toContain('Customize → Synced data')
  // No buttons: in the browser host a notice with buttons is a modal dialog.
  expect(action).toBeUndefined()
  expect(homeSyncSettings().noticeShown).toBe(true)
})

it('leaves the categories that are off out of user and project uploads, replacing the earlier copy', async () => {
  await setHomeSync({ off: ['agents', 'instructions', 'settings', 'plugins', 'skills'] })
  const uploads = requests.filter(request => request.method === 'POST')
  expect(uploads.map(request => request.url)).toEqual([`${base}/user`, `${base}/project`])
  expect(base.startsWith('https://bridge.example:8443/api/sync/')).toBe(true)
  for (const { body } of uploads) {
    expect(body.agents).toEqual({})
    expect(body.skills).toEqual({})
    expect(body.plugins).toEqual({})
    expect(body.toolHookPlugins).toEqual([])
    expect(body.claudeMd).toBeUndefined()
    expect(body.settings).toBeUndefined()
    expect(Object.keys(body.commands)).toEqual(['c.md'])
    expect(Object.keys(body.rules)).toEqual(['r.md'])
    expect(Object.keys(body.componentSources).every(file => file.startsWith('commands/'))).toBe(true)
  }
})

it('turned off: no files are sent, and the user scope keeps the server without a copy', async () => {
  const view = await setHomeSync({ enabled: false })
  expect(view).toMatchObject({ enabled: false, server: 'bridge.example:8443' })
  expect(requests).toEqual([{ url: base, method: 'DELETE' }])
  const user = await syncUserData('wss://bridge.example:8443', 'secret', { force: true })
  const project = await syncProjectData('wss://bridge.example:8443', 'secret', path.join(root, 'project'), { force: true })
  expect(user).toEqual({ ok: true, skipped: true })
  expect(project).toEqual({ ok: true, skipped: true })
  expect(requests).toEqual([{ url: base, method: 'DELETE' }, { url: base, method: 'DELETE' }])
  // A chat connecting within the minute does not repeat it.
  expect(await syncUserData('wss://bridge.example:8443', 'secret')).toEqual({ ok: true, skipped: true })
  await setHomeSync({ enabled: false })
  expect(requests).toHaveLength(2)
  expect(notices.showInformationMessage).not.toHaveBeenCalled()

  await setHomeSync({ enabled: true })
  expect(requests.slice(2).map(request => request.method)).toEqual(['POST', 'POST'])
})

it('no upload under way when sync is turned off lands after the removal', async () => {
  const uploading = syncUserData('wss://bridge.example:8443', 'secret', { force: true })
  await setHomeSync({ enabled: false })
  await uploading
  expect(homeSyncView().enabled).toBe(false)
  expect(requests.at(-1)?.method).toBe('DELETE')
  expect(requests.some(request => request.method === 'POST')).toBe(false)
})

it('keeps the choice in the client storage across restarts', async () => {
  const storageDir = path.join(root, 'storage')
  bindHomeSync({ configStore: store, storageDir, getProjectPaths: () => [] })
  await setHomeSync({ off: ['agents'] })
  bindHomeSync(null)
  expect(homeSyncSettings().off).toEqual([])
  bindHomeSync({ configStore: store, storageDir, getProjectPaths: () => [] })
  expect(homeSyncSettings()).toMatchObject({ enabled: true, off: ['agents'], noticeShown: true })
})

it('a workspace container uploading to its own server tells nobody, and the choice still holds', async () => {
  bindHomeSync({ configStore: store, settings: store, getProjectPaths: () => [], notices: false })
  status = 500
  await syncUserData('wss://bridge.example:8443', 'secret', { force: true })
  await setHomeSync({ enabled: false })
  // The removal failed: a chat start sees a failed synchronisation, not a silent copy.
  expect(await syncUserData('wss://bridge.example:8443', 'secret', { force: true })).toMatchObject({ ok: false })
  status = 200
  expect(await syncUserData('wss://bridge.example:8443', 'secret')).toEqual({ ok: true, skipped: true })
  expect(requests.at(-1)).toEqual({ url: base, method: 'DELETE' })
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(notices.showInformationMessage).not.toHaveBeenCalled()
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
})

it('a failed upload or removal is shown as a warning, once per message', async () => {
  status = 500
  await syncUserData('wss://bridge.example:8443', 'secret', { force: true })
  await syncUserData('wss://bridge.example:8443', 'secret', { force: true })
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledTimes(1))
  expect(notices.showWarningMessage.mock.calls[0]![0]).toContain('User sync failed: 500 refused')

  const view = await setHomeSync({ enabled: false })
  expect(view.error).toBe('the server did not remove its copy: 500')
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledTimes(2))
})

it.skipIf(process.platform !== 'win32')('waits for the actual upload choices instead of removing snapshots on a short lock', async () => {
  const file = path.join(root, 'home-sync.json')
  fs.writeFileSync(file, JSON.stringify({ homeSync: { enabled: true, off: ['agents'], noticeShown: true } }))
  bindHomeSync({ configStore: store, storageDir: root, getProjectPaths: () => [] })
  const read = fs.readFileSync
  let attempts = 0
  vi.spyOn(fs, 'readFileSync').mockImplementation((name, options) => {
    if (name === file && ++attempts <= 2) throw Object.assign(new Error('busy'), { code: 'EACCES' })
    return read(name, options)
  })
  const result = await syncUserData('wss://bridge.example:8443', 'secret')
  expect(result.ok).toBe(true)
  expect(requests.map(r => r.method)).toEqual(['POST'])
  expect(requests[0]?.body.agents).toEqual({})
  expect(notices.showWarningMessage).not.toHaveBeenCalled()
})

it('does not remove or replace server data when the local choice cannot be read', async () => {
  bindHomeSync({ configStore: store, storageDir: root, getProjectPaths: () => [] })
  fs.mkdirSync(path.join(root, 'home-sync.json'))
  expect((await syncUserData('wss://bridge.example:8443', 'secret')).ok).toBe(false)
  expect(requests).toEqual([])
  await vi.waitFor(() => expect(notices.showWarningMessage).toHaveBeenCalledOnce())
})
