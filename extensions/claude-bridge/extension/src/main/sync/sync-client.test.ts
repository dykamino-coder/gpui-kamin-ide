import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./plugin-snapshot', () => ({
  buildPluginSnapshots: async () => ({}),
  scopedToolHookPlugins: async () => [],
}))
import { refreshComponents, syncUserData, syncProjectData } from './sync-client'

let root: string | undefined
afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('publishes edits, renames and deletion before use even inside the ordinary sync debounce', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-component-refresh-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const cwd = path.join(root, 'project')
  const uploads: { url: string; body: any }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, options) => {
      uploads.push({ url, body: JSON.parse(options.body) })
      return { ok: true, json: async () => ({}) }
    }),
  )
  for (const base of [root, cwd]) {
    fs.mkdirSync(path.join(base, '.claude/commands'), { recursive: true })
    fs.writeFileSync(path.join(base, '.claude/commands/before.md'), 'BEFORE')
  }
  await syncUserData('ws://test', root)
  await syncProjectData('ws://test', root, cwd)
  for (const base of [root, cwd]) {
    fs.renameSync(path.join(base, '.claude/commands/before.md'), path.join(base, '.claude/commands/after.md'))
    fs.writeFileSync(path.join(base, '.claude/commands/after.md'), 'AFTER')
  }
  await refreshComponents('ws://test', root, cwd)
  expect(uploads).toHaveLength(4)
  for (const upload of uploads.slice(2)) {
    expect(upload.body.commands['before.md']).toBeUndefined()
    expect(upload.body.commands['after.md']).toContain('AFTER')
    expect(Object.keys(upload.body.componentSources)).toContain('commands/after.md')
  }
  for (const base of [root, cwd]) fs.unlinkSync(path.join(base, '.claude/commands/after.md'))
  await refreshComponents('ws://test', root, cwd)
  expect(uploads).toHaveLength(6)
  for (const upload of uploads.slice(4)) expect(upload.body.commands).toEqual({})
})

it('ordinary sync joins forced publication instead of racing it with an older upload', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-component-serialization-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  let started!: () => void
  let finish!: () => void
  const uploading = new Promise<void>((resolve) => {
    started = resolve
  })
  const uploaded = new Promise<void>((resolve) => {
    finish = resolve
  })
  const fetch = vi.fn(async () => {
    started()
    await uploaded
    return { ok: true }
  })
  vi.stubGlobal('fetch', fetch)
  const forced = refreshComponents('ws://test', root)
  await uploading
  const ordinary = syncUserData('ws://test', root)
  finish()
  await Promise.all([forced, ordinary])
  expect(fetch).toHaveBeenCalledTimes(1)
})
