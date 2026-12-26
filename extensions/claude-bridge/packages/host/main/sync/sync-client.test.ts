import { clearFileCache } from '../utils/file-read-cache'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./plugin-snapshot', () => ({ buildPluginSnapshots: async () => ({}) }))
vi.mock('./plugin-hooks', async (original) => ({
  ...await original<typeof import('./plugin-hooks')>(),
  scopedToolHookPlugins: async () => [],
}))
import { readEntrypointMd, refreshComponents, syncUserData, syncProjectData } from './sync-client'
import { initBridgeState } from '../bridge-state'
import { hashPluginHook } from './plugin-hooks'
import { projectHookOwner } from './project-hooks'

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
      return new Response('{}')
    }),
  )
  const folders = [path.join(root, '.kbridge/commands'), path.join(cwd, '.claude/commands')]
  for (const folder of folders) {
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'before.md'), 'BEFORE')
  }
  await syncUserData('ws://test', root)
  await syncProjectData('ws://test', root, cwd)
  for (const folder of folders) {
    fs.renameSync(path.join(folder, 'before.md'), path.join(folder, 'after.md'))
    fs.writeFileSync(path.join(folder, 'after.md'), 'AFTER')
  }
  await refreshComponents('ws://test', root, cwd)
  expect(uploads).toHaveLength(4)
  for (const upload of uploads.slice(2)) {
    expect(upload.body.commands['before.md']).toBeUndefined()
    expect(upload.body.commands['after.md']).toContain('AFTER')
    expect(Object.keys(upload.body.componentSources)).toContain('commands/after.md')
  }
  for (const folder of folders) fs.unlinkSync(path.join(folder, 'after.md'))
  await refreshComponents('ws://test', root, cwd)
  expect(uploads).toHaveLength(6)
  for (const upload of uploads.slice(4)) expect(upload.body.commands).toEqual({})
})

it('publishes project hooks only once they are allowed and keeps private values here', async () => {
  const project = root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-local-settings-'))
  initBridgeState(project)
  fs.mkdirSync(path.join(project, '.claude'))
  const hooks = (command: string) => ({ Stop: [{ hooks: [{ command, type: 'command' }] }] })
  const write = (file: string, data: unknown) => fs.writeFileSync(path.join(project, '.claude', file), `\uFEFF${JSON.stringify(data)}`)
  write('settings.json', { hooks: hooks('shared'), model: 'opus' })
  write('settings.local.json', { hooks: hooks('mine'), statusLine: 1, env: { TOKEN: 'private' }, permissions: { allow: ['Bash'] } })
  const sent: any[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
    sent.push(JSON.parse(options.body))
    return new Response('{}')
  }))
  const publish = () => syncProjectData('ws://test', project, project, { force: true })
  await publish()
  const mine = hashPluginHook('Stop', undefined, hooks('mine').Stop[0]!.hooks[0])
  fs.writeFileSync(path.join(project, 'plugin-hook-approvals.json'), JSON.stringify({ [projectHookOwner(project)]: [mine] }))
  await publish()
  expect(sent.map(body => [body.settings, body.localSettings, body.allowedHooks])).toEqual([
    ['{"model":"opus"}', '{"statusLine":1}', undefined],
    ['{"model":"opus"}', '{"statusLine":1}', JSON.stringify({ hooks: hooks('mine') })],
  ])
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
    return new Response('{}')
  })
  vi.stubGlobal('fetch', fetch)
  const forced = refreshComponents('ws://test', root)
  await uploading
  const ordinary = syncUserData('ws://test', root)
  finish()
  await Promise.all([forced, ordinary])
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('collects fresh files once for all refreshes arriving during an older upload', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-refresh-order-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const file = path.join(root, '.kbridge/skills/check/SKILL.md')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, 'before')
  const uploaded: string[] = []
  let uploading!: () => void
  let release!: () => void
  const started = new Promise<void>(resolve => { uploading = resolve })
  const gate = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    uploaded.push(JSON.parse(String(options.body)).skills['check/SKILL.md'])
    if (uploaded.length === 1) { uploading(); await gate }
    return new Response('{}')
  })
  const first = refreshComponents('ws://test', root)
  await started
  fs.writeFileSync(file, 'after')
  const later = Array.from({ length: 10 }, () => refreshComponents('ws://test', root!))
  release()
  await Promise.all([first, ...later])
  expect(uploaded.map(text => text.split('\n')[0])).toEqual(['before', 'after'])
})

it('shares user collection across simultaneous projects and keeps project publications separate', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-refresh-scopes-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const uploads: string[] = []
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    uploads.push(JSON.parse(String(options.body)).projectPath ?? 'user')
    return new Response('{}')
  })
  const projects = ['a', 'b', 'c'].map(p => path.join(root!, p))
  await Promise.all([...projects, ...projects].map(p => refreshComponents('ws://test', root!, p)))
  expect(uploads.sort()).toEqual(['user', ...projects].sort())
})

it('bounds parallel work across a wide tree of nested commands and retains all paths', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-refresh-tree-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const files = Array.from({ length: 96 }, (_, i) => 'group-' + i + '/sub/test.md')
  for (const file of files) {
    const full = path.join(root, '.kbridge/commands', file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, 'body')
  }
  let active = 0
  let peak = 0
  const read = fs.promises.open
  vi.spyOn(fs.promises, 'open').mockImplementation(async (file, options) => {
    if (!String(file).endsWith('test.md')) return read(file, options)
    peak = Math.max(peak, ++active)
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      return await read(file, options)
    } finally {
      active--
    }
  })
  const result = await readEntrypointMd(path.join(root, '.kbridge/commands'), 'commands')
  expect(Object.keys(result).sort()).toEqual(files.sort())
  expect(peak).toBeGreaterThan(0)
  expect(peak).toBeLessThanOrEqual(16)
})

it('sends byte-identical file maps when disk operations finish in opposite orders', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-refresh-order-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const commands = path.join(root, '.kbridge/commands')
  fs.mkdirSync(commands, { recursive: true })
  for (const file of ['a.md', 'z.md']) fs.writeFileSync(path.join(commands, file), file)
  const uploads: string[] = []
  vi.stubGlobal('fetch', async (_url: string, options: RequestInit) => {
    uploads.push(String(options.body))
    return new Response('{}')
  })
  for (const last of ['a.md', 'z.md']) {
    let release!: () => void
    const otherDone = new Promise<void>(resolve => { release = resolve })
    const read = fs.promises.open
    const reader = vi.spyOn(fs.promises, 'open').mockImplementation(async (file, options) => {
      if (String(file) === path.join(commands, last)) await otherDone
      const body = await read(file, options)
      if (path.dirname(String(file)) === commands) setImmediate(release)
      return body
    })
    clearFileCache()
    await refreshComponents('ws://test', root)
    reader.mockRestore()
  }
  expect(uploads).toHaveLength(2)
  expect(uploads[0]).toEqual(uploads[1])
})

it('publishes a linked skill with its text resources, but not what is linked inside it', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-linked-skill-'))
  const installed = path.join(root, '.agents/skills/linked')
  const skills = path.join(root, '.kbridge/skills')
  fs.mkdirSync(path.join(installed, 'references'), { recursive: true })
  fs.mkdirSync(path.join(root, 'outside'))
  fs.mkdirSync(skills, { recursive: true })
  fs.writeFileSync(path.join(installed, 'SKILL.md'), 'SKILL')
  fs.writeFileSync(path.join(installed, 'references/note.md'), 'NOTE')
  fs.writeFileSync(path.join(root, 'outside/private.md'), 'PRIVATE')
  fs.symlinkSync(path.join(root, 'outside'), path.join(installed, 'outside'), 'junction')
  fs.symlinkSync(installed, path.join(skills, 'linked'), 'junction')
  fs.symlinkSync(path.join(root, 'gone'), path.join(skills, 'gone'), 'junction')
  const sources: Record<string, string> = {}
  const files = await readEntrypointMd(skills, 'skills', sources)
  expect(Object.keys(files).sort()).toEqual(['linked/SKILL.md', 'linked/references/note.md'])
  expect(sources['skills/linked/SKILL.md']).toBe(path.join(skills, 'linked', 'SKILL.md'))
})

it('uploads nothing of Claude Code as project files for a chat in the home folder', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-home-project-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const project = path.join(root, 'project')
  const bodies: any[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
    bodies.push(JSON.parse(options.body))
    return new Response('{}')
  }))
  fs.mkdirSync(project)
  const files = {
    '.claude.json': '{"mcpServers":{}}', '.claude/settings.json': '{"env":{}}', '.claude/settings.local.json': '{"disableAllHooks":true}',
    '.claude/CLAUDE.md': 'x', '.claude/AGENTS.md': 'x', '.claude/skills/one/SKILL.md': 'x', '.claude/agents/one.md': 'x', '.claude/commands/one.md': 'x', '.claude/rules/one.md': 'x',
  }
  for (const folder of [root, project]) for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(folder, file)), { recursive: true })
    fs.writeFileSync(path.join(folder, file), text)
  }
  await syncProjectData('ws://test', root, root)
  await syncProjectData('ws://test', root, project)
  const sent = ({ claudeJson, settings, localSettings, dotClaudeMd, dotAgentsMd, skills, agents, commands, rules }: any) =>
    [claudeJson, settings, localSettings, dotClaudeMd, dotAgentsMd, ...[skills, agents, commands, rules].map(all => Object.keys(all)[0])].filter(Boolean)
  expect(bodies.map(body => sent(body).length)).toEqual([0, 9])
})

it('sends plugins with a project only where it has other ones than the person', async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-shared-plugins-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const write = (file: string, data: unknown) => {
    fs.mkdirSync(path.dirname(path.join(root!, file)), { recursive: true })
    fs.writeFileSync(path.join(root!, file), JSON.stringify(data))
  }
  const row = (name: string, more = {}) => ({ installPath: path.join(root!, name), ...more })
  for (const name of ['one', 'two']) write(`${name}/.claude-plugin/plugin.json`, { name })
  write('.kbridge/settings.json', { enabledPlugins: { 'one@m': true, 'two@m': true } })
  write('.kbridge/plugins/installed_plugins.json', { version: 2, plugins: {
    'one@m': [row('one')], 'two@m': [row('two', { projectPath: path.join(root, 'own') })],
  } })
  write('off/.claude/settings.json', { enabledPlugins: { 'one@m': false } })
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    if (url.endsWith('/published')) return new Response('{"ok":false}')
    sent = JSON.parse(String(options.body))
    return new Response('{}')
  }))
  let sent: any
  for (const [folder, shared] of [['plain', true], ['own', false], ['off', false]] as const) {
    await syncProjectData('ws://test', root, path.join(root, folder), { force: true })
    expect([folder, sent.userPlugins, 'plugins' in sent]).toEqual([folder, shared || undefined, !shared])
  }
})