import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadPluginOptions } from '../../plugin-helpers'
import { registerBrowseHandlers } from './handlers-browse'
import { registerContentHandlers } from './handlers-content'
import { registerOptionsHandlers } from './handlers-options'

const handlers = vi.hoisted(() => new Map<string, (...args: any[]) => any>())
vi.mock('@kaminide/host-compat', () => ({
  ipcMain: { handle: (name: string, handler: (...args: any[]) => any) => handlers.set(name, handler) },
}))

const ID = 'lint@shop'
let home: string, market: string, cache: string
const put = (file: string, value: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
}
const registry = (value: unknown) => put(path.join(home, '.claude/plugins/installed_plugins.json'), value)
const call = async (name: string, ...args: unknown[]) => handlers.get(name)!({ sender: { send() {} } }, ...args)

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-installed-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  market = path.join(home, 'market')
  cache = path.join(home, 'cache')
  put(path.join(home, '.claude/plugins/known_marketplaces.json'), { shop: { installLocation: market } })
  put(path.join(market, '.claude-plugin/marketplace.json'), {
    name: 'shop', plugins: ['lint', 'other'].map(name => ({ name, source: './plugins/' + name })),
  })
  for (const name of ['lint', 'other']) put(path.join(market, 'plugins', name, '.claude-plugin/plugin.json'), { name })
  put(path.join(cache, '.claude-plugin/plugin.json'), {
    name: 'lint', description: 'Checks code', userConfig: { level: { type: 'string', default: 'low' } },
  })
  registerBrowseHandlers()
  registerContentHandlers()
  registerOptionsHandlers(async () => {})
})
afterEach(() => {
  vi.restoreAllMocks()
  handlers.clear()
  fs.rmSync(home, { recursive: true, force: true })
})

const state = (rows: any[]) => rows.map(row => [row.name, row.isInstalled, row.isCached])

it('shows an installed plugin in every list', async () => {
  registry({ version: 2, plugins: { [ID]: [{ installPath: cache, version: '1.2.0' }] } })
  expect(await call('plugins:list-installed')).toMatchObject([
    { name: 'lint', marketplace: 'shop', version: '1.2.0', description: 'Checks code', isCached: true, enabled: true },
  ])
  const expected = [['lint', true, true], ['other', false, false]]
  expect(state(await call('plugins:browse-marketplace', 'shop'))).toEqual(expected)
  expect(state(await call('plugins:browse-nested-marketplace', market))).toEqual(expected)
  expect(await call('plugins:get-options-schema', ID)).toMatchObject({ schema: { level: { default: 'low' } } })
  expect(loadPluginOptions(ID)).toEqual({ level: 'low' })
})

describe.each([
  ['missing', undefined],
  ['malformed', '{"version": 2,'],
  ['of an older version', { version: 1, plugins: { [ID]: { installPath: 'x' } } }],
])('with a registry that is %s', (_, value) => {
  it('lists nothing as installed', async () => {
    if (value) registry(value)
    expect(await call('plugins:list-installed')).toEqual([])
    const expected = [['lint', false, false], ['other', false, false]]
    expect(state(await call('plugins:browse-marketplace', 'shop'))).toEqual(expected)
    expect(state(await call('plugins:browse-nested-marketplace', market))).toEqual(expected)
    expect(await call('plugins:get-options-schema', ID)).toEqual({ schema: {}, values: {}, sensitiveKeys: [] })
    expect(loadPluginOptions(ID)).toEqual({})
  })
})
