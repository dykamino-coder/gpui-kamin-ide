import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, expect, it, vi } from 'vitest'
import { testHome } from '../sources/home.test-support'
import { cloneMarketplace } from './clone'
import { knownMarketplaces } from './known-store'

const git = vi.hoisted(() => vi.fn())
vi.mock('../lib/git-async', () => ({ runGit: git }))

const home = testHome()
/** What the next download brings. */
let files: Record<string, unknown>
const url = 'https://example.invalid/team/plug.git'
const kept = () => fs.existsSync(home.at('.kbridge/plugins/marketplaces')) ? fs.readdirSync(home.at('.kbridge/plugins/marketplaces')) : []

beforeEach(() => {
  files = { '.claude-plugin/marketplace.json': { name: 'opmarket', plugins: [] } }
  git.mockReset().mockImplementation(async (args: string[]) => {
    for (const [file, value] of Object.entries(files)) {
      const target = path.join(args.at(-1)!, file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, typeof value === 'string' ? value : JSON.stringify(value))
    }
    return { stdout: '' }
  })
})

it('takes the name a marketplace gives itself, from Git and from a folder', async () => {
  expect(await cloneMarketplace({ rawInput: url })).toMatchObject({ name: 'opmarket', installLocation: home.at('.kbridge/plugins/marketplaces/opmarket') })
  home.put('plug/.claude-plugin/marketplace.json', { name: 'folder-market', plugins: [] })
  expect(await cloneMarketplace({ name: null, rawInput: home.at('plug') })).toMatchObject({ name: 'folder-market', installLocation: home.at('plug') })
  expect(Object.keys(knownMarketplaces())).toEqual(['opmarket', 'folder-market'])
  expect(kept()).toEqual(['opmarket'])
})

it('asks for another name when that one is taken, and keeps the one that is there', async () => {
  await cloneMarketplace({ rawInput: url })
  const before = knownMarketplaces()
  await expect(cloneMarketplace({ rawInput: 'https://example.invalid/other' })).rejects.toMatchObject({
    code: 'MARKETPLACE_EXISTS', message: 'There is already a marketplace "opmarket". Give this one another name.',
  })
  await expect(cloneMarketplace({ name: 'opmarket', rawInput: url })).rejects.toMatchObject({ code: 'MARKETPLACE_EXISTS' })
  expect([knownMarketplaces(), kept()]).toEqual([before, ['opmarket']])
  expect((await cloneMarketplace({ name: 'other', rawInput: 'https://example.invalid/other' })).name).toBe('other')
  home.put('.kbridge/plugins/marketplaces/left/notes.txt', 'keep')
  files = { '.claude-plugin/marketplace.json': { name: 'left', plugins: [] } }
  await expect(cloneMarketplace({ rawInput: url })).rejects.toMatchObject({ code: 'MARKETPLACE_EXISTS' })
  expect(kept()).toEqual(['left', 'opmarket', 'other'])
})

it('asks for a name when its own cannot be a part of an id', async () => {
  for (const name of ['local', 'My market', '../out', '..']) {
    files = { '.claude-plugin/marketplace.json': { name, plugins: [] } }
    await expect(cloneMarketplace({ rawInput: url })).rejects.toMatchObject({ code: 'MARKETPLACE_NAME' })
  }
  files = { '.claude-plugin/marketplace.json': '{' }
  await expect(cloneMarketplace({ rawInput: url })).rejects.toThrow()
  expect([knownMarketplaces(), kept()]).toEqual([{}, []])
})

it('calls one without a name by its address, never by what signs in to it', async () => {
  files = { 'readme.md': 'x' }
  expect((await cloneMarketplace({ rawInput: url })).name).toBe('plug')
  expect((await cloneMarketplace({ rawInput: 'https://example.invalid', auth: { token: 'private' } })).name).toBe('example.invalid')
})
