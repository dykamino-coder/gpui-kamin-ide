import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { expect, it, vi } from 'vitest'
import { runGit } from '../lib/git-async'
import { refreshAllMarketplaces, marketplaceAhead, refreshMarketplaceOnce } from '../marketplace/refresh'
import { installListed } from '../plugins/operations'
import { takeListed, testHome } from './home.test-support'

vi.mock('@kaminide/host-compat', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
const { at, put, json, text } = testHome()
const source = '.claude/plugins/marketplaces/shop'
const copy = '.kbridge/plugins/marketplaces/shop'
const known = '.kbridge/plugins/known_marketplaces.json'
const manifest = '.claude-plugin/marketplace.json'
const plugin = '.claude-plugin/plugin.json'
const catalog = { name: 'shop', plugins: [{ name: 'lint', source: './plugins/lint' }] }
const take = () => takeListed('claude', ['marketplace/shop'])

function fixture(address: object = { source: 'directory', path: at(source) }) {
  put('.claude/plugins/known_marketplaces.json', { shop: { installLocation: at(source), source: address } })
  put(`${source}/${manifest}`, catalog)
  put(`${source}/.agents/plugins/marketplace.json`, {
    plugins: [{ name: 'base', source: { source: 'local', path: 'plugins/base' } }],
  })
  put(`${source}/plugins/lint/${plugin}`, { name: 'lint', version: '1.0.0', dependencies: ['base'] })
  put(`${source}/plugins/base/${plugin}`, { name: 'base', version: '1.0.0' })
  put(`${source}/unused/readme`, 'extra')
}

it('imports descriptions, installs on demand with dependencies, and keeps both copies offline', async () => {
  fixture()
  expect((await take()).failed).toEqual([])
  expect(fs.readdirSync(at(copy)).sort()).toEqual(['.agents', '.claude-plugin'])
  expect(json(known).shop.catalogOrigin).toBe(at(source))
  const result = await installListed('lint', 'shop', '')
  expect(result.dependencies).toContain('base@shop')
  fs.renameSync(at(source), at('gone'))
  expect(await refreshAllMarketplaces()).toEqual({ ok: true, results: [] })
  await expect(installListed('lint', 'shop', result.cacheDir)).rejects.toThrow(
    'Reconnect to the original folder or repository to install this plugin.')
  const installed = json('.kbridge/plugins/installed_plugins.json').plugins
  for (const name of ['base', 'lint']) {
    const file = installed[name + '@shop'][0].installPath + '/' + plugin
    expect(JSON.parse(fs.readFileSync(file, 'utf8')).name).toBe(name)
  }
})

it.each(['root', 'explicit', 'child', 'absolute'])('installs a plugin from the %s folder on demand', async mode => {
  fixture()
  const base = mode === 'absolute' ? 'external' : mode === 'child' ? source + '/docs' : source
  const folder = mode === 'absolute' ? { source: 'directory', path: at(base) } : mode === 'explicit' ? './' : undefined
  put(source + '/' + manifest, { plugins: [{ name: 'docs', source: folder }, ...catalog.plugins] })
  put(base + '/' + plugin, { name: 'docs', version: '1.0.0' })
  put(base + '/commands/read.md', 'Read')
  if (mode === 'child') put(source + '/' + plugin, { name: 'other' })
  expect((await take()).failed).toEqual([])
  expect(fs.readdirSync(at(copy)).sort()).toEqual(['.agents', '.claude-plugin'])
  const { cacheDir } = await installListed('docs', 'shop', '')
  expect(fs.readFileSync(cacheDir + '/commands/read.md', 'utf8')).toBe('Read')
  for (const other of [manifest, 'plugins/lint', 'plugins/base']) expect(fs.existsSync(cacheDir + '/' + other)).toBe(false)
})

it('does not replace a declared directory with the path shown by the page or a different plugin', async () => {
  fixture()
  const folder = { source: 'directory', path: at('external') }
  put(source + '/' + manifest, { plugins: [{ name: 'docs', source: folder }] })
  put('external/' + plugin, { name: 'wrong' })
  put('page/' + plugin, { name: 'docs' })
  await take()
  await expect(installListed('docs', 'shop', at('page'))).rejects.toThrow('Check the directory')
})

it('does not install an unrelated root plugin when a child disappears', async () => {
  fixture()
  put(source + '/' + manifest, { plugins: [{ name: 'docs' }] })
  put(source + '/' + plugin, { name: 'other' })
  await take()
  await expect(installListed('docs', 'shop', '')).rejects.toThrow('no folder or root plugin')
})

it('takes only the named skills of a plugin sharing the root of a marketplace', async () => {
  fixture()
  put(source + '/' + manifest, { plugins: [{ name: 'docs', source: './', skills: ['./skills/docs'] }] })
  put(source + '/skills/docs/SKILL.md', 'Docs')
  put(source + '/skills/private/SKILL.md', 'Another plugin')
  await take()
  const { cacheDir } = await installListed('docs', 'shop', '')
  expect(fs.readdirSync(cacheDir)).toEqual(['skills'])
  expect(fs.readdirSync(cacheDir + '/skills')).toEqual(['docs'])
  expect(fs.readFileSync(cacheDir + '/skills/docs/SKILL.md', 'utf8')).toBe('Docs')
})

it('describes nested plugins in a folder without an index', async () => {
  fixture()
  fs.unlinkSync(at(source + '/' + manifest))
  fs.unlinkSync(at(source + '/.agents/plugins/marketplace.json'))
  put(source + '/plugins/group/another/' + plugin, { name: 'third', description: 'In a group' })
  expect((await take()).failed).toEqual([])
  expect(json(copy + '/' + manifest).plugins).toContainEqual({
    name: 'third', description: 'In a group', source: './plugins/group/another',
  })
  expect((await installListed('third', 'shop', '')).pluginName).toBe('third')
})

it('refreshes only descriptions and keeps the previous list on failure', async () => {
  fixture()
  await take()
  put(`${source}/${manifest}`, { ...catalog, name: 'new' })
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: true })
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true, changed: false })
  put(source + '/.agents/plugins/marketplace.json', '{')
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: false })
  expect(json(copy + '/.agents/plugins/marketplace.json').plugins[0].name).toBe('base')
  fs.renameSync(at(source), at('gone'))
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: false })
  expect(json(`${copy}/${manifest}`).name).toBe('new')
})

it('leaves a full checkout intact and never treats it as a partial copy', async () => {
  fixture()
  put(known, { shop: { installLocation: at(copy), source: { source: 'directory', path: at(source) } } })
  put(`${copy}/plugins/other/readme`, 'offline')
  expect((await take()).failed).toEqual([])
  expect(text(`${copy}/plugins/other/readme`)).toBe('offline')
  expect(json(known).shop.catalogOrigin).toBeUndefined()
})

it('refuses to replace a full local checkout with a different catalog', async () => {
  fixture()
  const previous = { shop: { installLocation: at(copy), source: { source: 'git', url: 'https://example.test/old' } } }
  put(known, previous)
  put(copy + '/readme', 'offline')
  expect((await take()).failed).toMatchObject([{ error: expect.stringContaining('local copy') }])
  expect(text(copy + '/readme')).toBe('offline')
  expect(json(known)).toEqual(previous)
})

it('registers a change of source even when the catalog bytes match', async () => {
  fixture()
  expect((await take()).failed).toEqual([])
  const address = { source: 'git', url: 'https://example.test/catalog' }
  fixture(address)
  expect((await take()).failed).toEqual([])
  expect(json(known).shop.source).toEqual(address)
})

it('rejects paths above the source, including those supplied by the page', async () => {
  fixture()
  put(`${source}/${manifest}`, { plugins: [{ name: 'lint', source: '../elsewhere' }] })
  put(`${source}/../elsewhere/${plugin}`, { name: 'lint' })
  await take()
  await expect(installListed('lint', 'shop', at(source + '/../elsewhere'))).rejects.toThrow('Reconnect')
})

it('retrieves the pinned folder from a repository when the original disappears', async () => {
  const url = 'https://git.example.invalid/shop'
  put('gitconfig', `[url "${pathToFileURL(at('repo')).href}"]\n insteadOf = ${url}\n[protocol "file"]\n allow = always\n`)
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  vi.stubEnv('GIT_CONFIG_GLOBAL', at('gitconfig'))
  const git = (...args: string[]) => runGit(['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args],
    { cwd: at('repo'), timeoutMs: 20_000 })
  const shared = { name: 'docs', source: './', skills: ['./skills/docs'] }
  put('repo/' + manifest, { plugins: [...catalog.plugins, shared] })
  put('repo/skills/docs/SKILL.md', 'Docs')
  put('repo/skills/other/SKILL.md', 'Other')
  put('repo/plugins/lint/' + plugin, { name: 'lint', version: '1.1.0' })
  put('repo/plugins/extra/unused', 'extra')
  await git('init', '--quiet')
  await git('add', '.')
  await git('commit', '-qm', 'first')
  const sha = (await git('rev-parse', 'HEAD')).stdout.trim()
  put('repo/plugins/lint/' + plugin, { name: 'lint', version: '2.0.0' })
  await git('commit', '-qam', 'second')
  fixture({ source: 'git', url, ref: sha })
  await take()
  fs.renameSync(at(source), at('gone'))
  const ahead = await marketplaceAhead('shop', at('preview'))
  expect(fs.readdirSync(ahead!)).toEqual(['.claude-plugin'])
  expect(await refreshMarketplaceOnce('shop')).toMatchObject({ ok: true })
  expect(await installListed('lint', 'shop', '')).toMatchObject({ version: '1.1.0' })
  const { cacheDir } = await installListed('docs', 'shop', '')
  expect(fs.readdirSync(cacheDir + '/skills')).toEqual(['docs'])
  expect(fs.readdirSync(at('.kbridge/plugins/sources/shop/docs/skills'))).toEqual(['docs'])
  expect(fs.existsSync(at('.kbridge/plugins/sources/shop/lint/plugins/extra'))).toBe(false)
}, 60_000)
