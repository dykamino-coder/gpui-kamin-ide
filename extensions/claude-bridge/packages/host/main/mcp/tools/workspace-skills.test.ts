import fs from 'node:fs/promises'
import os from 'node:os'
import YAML from 'yaml'
import { SkillMetadata } from './skill-metadata'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeTool } from '../executor'
import { PermissionManager } from '../permission-manager'

vi.mock('vscode', () => ({}))

let home: string
let project: string
let sibling: string

async function write(file: string, text: string) {
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, text)
}
function skill(dir: string, name: string, extra = '') {
  return write(path.join(dir, name, 'SKILL.md'), '---\ndescription: Use ' + name + '\n' + extra + '---\nReturn sample-result for a sample request.')
}
async function catalog(cwd?: string) {
  const result = await executeTool('ListWorkspaceSkills', {}, { cwd, tabId: 'test-tab' })
  return JSON.parse(result.content[0]!.text!).skills as Array<{ name: string; source: string; description: string; file_path: string }>
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), 'bridge-skills-'))
  project = path.join(home, 'project-one')
  sibling = path.join(home, 'project-two')
  vi.spyOn(os, 'homedir').mockReturnValue(home)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe('workspace skill discovery and ordinary Read', { timeout: 30_000 }, () => {
  it('acknowledges server discovery without a second scan and refuses model-supplied flags', async () => {
    const open = vi.spyOn(fs, 'realpath')
    const ack = await executeTool('ListWorkspaceSkills', {}, { cwd: project, serverSkillCatalog: true })
    expect(ack).toEqual({ content: [] })
    expect(open).not.toHaveBeenCalled()
    const spoofed = await executeTool('ListWorkspaceSkills', { serverSkillCatalog: true }, { cwd: project })
    expect(spoofed.isError).toBe(true)
  })

  it('finds a skill whose folder is a link, under the name of the link', async () => {
    const installed = path.join(home, '.agents', 'skills')
    await skill(installed, 'real-name')
    const local = path.join(project, '.claude', 'skills')
    await fs.mkdir(local, { recursive: true })
    await fs.symlink(path.join(installed, 'real-name'), path.join(local, 'linked'), 'junction')
    for (let round = 0; round < 2; round++)
      expect(await catalog(project)).toMatchObject([{ name: 'linked', source: 'project', file_path: path.join(local, 'linked', 'SKILL.md') }])
  })
  it('reuses unchanged text and notices edits and opt-outs on the next call', async () => {
    const local = path.join(project, '.claude', 'skills')
    await skill(local, 'one')
    // Unknown filesystems must use the asynchronous reader.
    vi.spyOn(fs, 'statfs').mockRejectedValue(new Error('unsupported filesystem'))
    const read = vi.spyOn(fs, 'open')
    const reads = () => read.mock.calls.filter(([file]) => file === path.join(local, 'one', 'SKILL.md'))
    expect(await catalog(project)).toHaveLength(1)
    expect(await catalog(project)).toHaveLength(1)
    expect(reads()).toHaveLength(1)
    await skill(local, 'one', 'disable-model-invocation: true\n')
    expect(await catalog(project)).toEqual([])
    expect(reads()).toHaveLength(2)
  })

  it('reuses parsed summaries but recomputes the source and notices replacement and removal', async () => {
    // One folder is both that of a project and that of Bridge.
    vi.stubEnv('KBRIDGE_HOME', path.join(home, '.claude'))
    const local = path.join(home, '.claude', 'skills')
    const file = path.join(local, 'one', 'SKILL.md')
    await skill(local, 'one')
    const parse = vi.spyOn(YAML, 'parse')
    expect(await catalog(home)).toMatchObject([{ name: 'one', source: 'project' }])
    expect(await catalog()).toMatchObject([{ name: 'one', source: 'user' }])
    expect(parse.mock.calls.filter(([text]) => text.includes('Use one'))).toHaveLength(1)
    const original = await fs.stat(file)
    await write(file + '.new', (await fs.readFile(file, 'utf8')).replace('Use one', 'Use two'))
    await fs.utimes(file + '.new', original.atime, original.mtime)
    await fs.rename(file + '.new', file)
    expect(await catalog()).toMatchObject([{ description: 'Use two' }])
    await fs.unlink(file)
    expect(await catalog()).toEqual([])
  })

  it('keeps sorted precedence across leaf batches and stops before reading cancelled batches', async () => {
    const local = path.join(project, '.claude', 'skills')
    const names = Array.from({ length: 35 }, (_, i) => 'item-' + i)
    await Promise.all(names.map(name => skill(local, name, 'name: shared\n')))
    expect(await catalog(project)).toMatchObject([{ name: 'shared', description: 'Use item-0' }])
    // A second scan of the first tree would now reuse its leaf names.
    const fresh = path.join(sibling, '.claude', 'skills')
    await Promise.all(names.map(async name => {
      await skill(fresh, name)
      await write(path.join(fresh, name, 'extra.md'), 'mixed leaf')
    }))
    const task = new AbortController()
    const open = fs.opendir
    let opened = 0
    vi.spyOn(fs, 'opendir').mockImplementation(async directory => {
      if (++opened === 3) task.abort(new Error('cancel leaf scan'))
      return open(directory)
    })
    const stat = vi.spyOn(SkillMetadata.prototype, 'stat')
    const result = await executeTool('ListWorkspaceSkills', {}, { cwd: sibling, signal: task.signal })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('cancel leaf scan')
    expect(opened).toBeLessThanOrEqual(17)
    expect(stat.mock.calls.some(([file]) => String(file).endsWith('SKILL.md'))).toBe(false)
  })

  it('rechecks the leaf when a folder is replaced, including changed filename casing', async () => {
    const root = path.join(project, '.claude', 'skills')
    await skill(root, 'one')
    expect(await catalog(project)).toMatchObject([{ name: 'one' }])
    const opened = vi.spyOn(fs, 'opendir')
    expect(await catalog(project)).toMatchObject([{ name: 'one' }])
    const leaf = path.join(root, 'one')
    expect(opened.mock.calls.some(([dir]) => dir === leaf)).toBe(false)
    await fs.rename(leaf, path.join(project, 'moved'))
    await write(path.join(leaf, 'skill.md'), '---\nname: changed\n---\nBody')
    expect(await catalog(project)).toMatchObject([{ name: 'changed', file_path: path.join(leaf, 'skill.md') }])
    expect(opened.mock.calls.some(([dir]) => dir === leaf)).toBe(true)
  })

  it('stops a cancelled local scan before reading any skill', async () => {
    await skill(path.join(project, '.claude', 'skills'), 'one')
    const task = new AbortController()
    const open = fs.opendir
    vi.spyOn(fs, 'opendir').mockImplementationOnce(async directory => {
      task.abort(new Error('catalog cancelled'))
      return open(directory)
    })
    const read = vi.spyOn(fs, 'open')
    const result = await executeTool('ListWorkspaceSkills', {}, { cwd: project, signal: task.signal })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('catalog cancelled')
    expect(read).not.toHaveBeenCalled()
  })

  it('selects the owning project, applies precedence, and returns just the information needed to read the skill', async () => {
    const user = path.join(home, '.kbridge', 'skills')
    const local = path.join(project, '.claude', 'skills')
    await skill(user, 'common')
    await skill(local, 'common')
    await skill(user, 'old-slug', 'name: same-display-name\n')
    await skill(local, 'new-slug', 'name: same-display-name\ndisable-model-invocation: true\n')
    await skill(user, 'hidden')
    await skill(local, 'hidden', 'disable-model-invocation: true\n')
    await skill(local, 'with-hook', 'hooks: {}\n')
    await skill(local, 'limited', 'allowed-tools: Read\n')
    await skill(path.join(sibling, '.claude', 'skills'), 'other')
    const list = await catalog(project)
    expect(list).toEqual([{ name: 'common', source: 'project', description: 'Use common', file_path: path.join(local, 'common', 'SKILL.md') }])
    expect(JSON.stringify(list)).not.toContain('sample-result')
    const read = await executeTool('Read', { file_path: list[0]!.file_path }, { cwd: project })
    expect(read.content[0]!.text).toContain('Return sample-result')
    expect((await catalog()).map(s => s.name)).toEqual(['common', 'hidden', 'same-display-name'])
    expect((await catalog(sibling)).map(s => s.name).sort()).toEqual(['common', 'hidden', 'other', 'same-display-name'])
    expect(new PermissionManager().getToolCategory('ListWorkspaceSkills')).toBe('read-only')
  })

  it('skips dependency trees under a root declaration and reports an incomplete deep scan', async () => {
    const root = path.join(home, 'synthetic-plugin')
    await write(path.join(home, '.kbridge/plugins/installed_plugins.json'), JSON.stringify({
      version: 2, plugins: { 'sample@fixture': [{ scope: 'user', installPath: root }] },
    }))
    await write(path.join(root, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'sample', skills: '.' }))
    await skill(path.join(root, 'node_modules'), 'dependency')
    await skill(path.join(root, 'handbook'), 'visible')
    await skill(path.join(root, ...Array(17).fill('nested')), 'deep')
    const result = await executeTool('ListWorkspaceSkills', {}, { cwd: project })
    const catalog = JSON.parse(result.content[0]!.text!)
    expect(catalog.incomplete).toBe(true)
    expect(catalog.skills.map((s: { name: string }) => s.name)).toEqual(['visible'])
  })

  async function installPair() {
    const plugins: Record<string, unknown> = {}
    for (const name of ['one', 'two']) {
      const installPath = path.join(home, name)
      plugins[name + '@sample'] = [{ scope: 'user', installPath }]
      await write(path.join(installPath, '.claude-plugin/plugin.json'), JSON.stringify({ name }))
      await skill(path.join(installPath, 'skills'), name)
    }
    const dir = path.join(home, '.kbridge/plugins')
    await write(path.join(dir, 'installed_plugins.json'), JSON.stringify({ version: 2, plugins }))
    await write(path.join(dir, 'known_marketplaces.json'), JSON.stringify({ sample: { installLocation: home } }))
    return path.join(home, '.claude-plugin/marketplace.json')
  }

  it('reads each declaration once per scan and respects subsequent opt-outs', async () => {
    const market = await installPair()
    await write(market, '{"plugins":[]}')
    const reads = vi.spyOn(fs, 'readFile')
    expect(await catalog(project)).toHaveLength(2)
    const files = reads.mock.calls.map(([file]) => path.basename(String(file)))
    expect(files.filter(f => f === 'marketplace.json')).toHaveLength(1)
    expect(files.filter(f => f === 'plugin.json')).toHaveLength(2)
    await write(market, '{"plugins":[{"name":"one","defaultEnabled":false}]}')
    expect((await catalog(project)).map(s => s.name)).toEqual(['two'])
  })

  it('stops resolving plugins when cancelled during the first manifest read', async () => {
    await installPair()
    const task = new AbortController()
    const read = fs.readFile
    let count = 0
    vi.spyOn(fs, 'readFile').mockImplementation(async (file, options) => {
      if (path.basename(String(file)) === 'plugin.json') {
        count++
        task.abort(new Error('cancel plugin scan'))
      }
      return read(file, options)
    })
    const result = await executeTool('ListWorkspaceSkills', {}, { cwd: project, signal: task.signal })
    expect(result.content[0]!.text).toContain('cancel plugin scan')
    expect(count).toBe(1)
  })

  it('follows enabled, current, project-scoped marketplace installations without consulting the focused tab', async () => {
    const first = path.join(home, 'installed', 'v1')
    const second = path.join(home, 'installed', 'v2')
    const plugin = 'sample@fixture'
    const installed = (root: string) => write(path.join(home, '.kbridge/plugins/installed_plugins.json'), JSON.stringify({
      version: 2, plugins: { [plugin]: [{ scope: 'project', projectPath: project, installPath: root }] },
    }))
    for (const [root, name] of [[first, 'first'], [second, 'second']] as const) {
      await write(path.join(root, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'sample', skills: ['./manual'] }))
      await skill(path.join(root, 'manual'), name)
    }
    await installed(first)
    expect((await catalog(project)).map(s => [s.name, s.source])).toEqual([['first', 'plugin:sample@fixture']])
    expect(await catalog(sibling)).toEqual([])
    expect(await catalog()).toEqual([])
    await installed(second)
    expect((await catalog(project)).map(s => s.name)).toEqual(['second'])
    await write(path.join(home, '.kbridge/settings.json'), JSON.stringify({ enabledPlugins: { [plugin]: false } }))
    expect(await catalog(project)).toEqual([])
  })
})
