// A fresh profile, local fixtures and a fake HTTP response. No network.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { initBridgeState } from '../bridge-state'
import { imageUrl, iconLimit } from './image'
import { acceptIcons, catalogIcon, connectorRoot, pluginIcon, previewKeys, serverIcon, skillIcon } from './registry'

import { newServerState } from '../mcp/server-state'
import { serverInfo } from '../mcp/server-info'
import { teardownServer } from '../mcp/connection-lifecycle'
import { ConnectorChanges } from '../mcp/connector-changes'
import { heldOnce } from '../../held-file.test-support'

vi.mock('vscode', () => ({}))
vi.mock('../mcp/oauth-store', () => ({ deleteTokens: vi.fn() }))

const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle r="20"/></svg>')
const url = 'data:image/svg+xml;base64,' + svg.toString('base64')
const config = { id: 'test', name: 'map', type: 'http' as const, enabled: true, url: 'https://example.test/mcp' }
const offered = { src: 'https://example.test/map.svg', mimeType: 'image/svg+xml' }
let root: string, plugin: string
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), 'catalog-icons-'))
  plugin = path.join(root, 'plugin')
  await mkdir(plugin)
  initBridgeState(root)
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(async () => {
  vi.unstubAllGlobals()
  await rm(root, { recursive: true, force: true })
})

it('only resolves registered keys, preferring the named file and keeping skill art separate', async () => {
  const file = path.join(plugin, 'brand.svg')
  const key = await pluginIcon(plugin, './brand.svg')!
  expect(await catalogIcon(file)).toBeNull()
  expect(await catalogIcon(key!)).toBeNull()
  await writeFile(file, svg)
  const logo = await catalogIcon((await pluginIcon(plugin, './brand.svg'))!)
  expect(logo).toBe(url)
  const skill = path.join(plugin, 'skills/one')
  await mkdir(path.join(skill, 'assets'), { recursive: true })
  const own = await skillIcon(path.join(skill, 'SKILL.md'), plugin)
  expect(await catalogIcon(own!)).toBeNull()
  await writeFile(path.join(skill, 'assets/logo.svg'), svg)
  expect(await catalogIcon((await skillIcon(path.join(skill, 'SKILL.md'), plugin))!)).toBe(logo)
  expect(fetch).not.toHaveBeenCalled()
})

it('does not follow an absolute path, traversal or a directory link out of the plugin', async () => {
  const file = path.join(root, 'outside.svg')
  await writeFile(file, svg)
  await symlink(root, path.join(plugin, 'link'), 'junction')
  for (const candidate of [file, '../outside.svg', '..\\outside.svg', 'link/outside.svg']) {
    expect(await catalogIcon((await pluginIcon(plugin, candidate))!)).toBeNull()
  }
  expect(await catalogIcon((await skillIcon(path.join(root, 'SKILL.md'), plugin))!)).toBeNull()
})

it('rejects active content, oversized images, animations and wrong types', async () => {
  for (const text of ['<script/>', '<foreignObject/>', '<animate/>', '<image href="https://example.test"/>', '<g onload="x"/>']) {
    expect(imageUrl(Buffer.from('<svg>' + text + '</svg>'))).toBeNull()
  }
  expect(imageUrl(svg, 'image/png')).toBeNull()
  expect(imageUrl(Buffer.alloc(iconLimit + 1))).toBeNull()
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8ZkAAAAASUVORK5CYII=', 'base64')
  expect(imageUrl(png)).toBeNull() // неверная CRC данных
  const valid = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==', 'base64')
  expect(imageUrl(valid)).toMatch(/^data:image\/png;/)
  expect(imageUrl(Buffer.concat([valid, Buffer.from('acTL')]))).toBeNull()
  valid.writeUInt32BE(8192, 16)
  expect(imageUrl(valid)).toBeNull()
})

function connected() {
  const state = newServerState({ ...config })
  state.status = 'connected'
  return state
}

it('discards a truncated preferred file and preserves the next candidate', async () => {
  const prefix = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(prefix)
  prefix.writeUInt32BE(16, 16)
  prefix.writeUInt32BE(16, 20)
  expect(imageUrl(prefix)).toBeNull()
  await writeFile(path.join(plugin, 'icon.png'), prefix)
  await writeFile(path.join(plugin, 'icon.svg'), '<!-- credit -->' + svg)
  const key = (await pluginIcon(plugin, undefined))!
  expect(await catalogIcon(key)).toBe('data:image/svg+xml;base64,' + Buffer.from('<!-- credit -->' + svg).toString('base64'))
})

it('keeps text intact for the browser and limits static SVG complexity', () => {
  const wordmark = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><text y="28">Hi</text></svg>')
  expect(imageUrl(wordmark)).toBe('data:image/svg+xml;base64,' + wordmark.toString('base64'))
  for (const body of ['<filter/>', '<use/>', '<path/>'.repeat(513), ' '.repeat(65536)]) {
    expect(imageUrl(Buffer.from('<svg>' + body + '</svg>'))).toBeNull()
  }
})

it('keeps the picture for an offline start when a scanner holds the file for a moment', async () => {
  const state = connected()
  acceptIcons(state, [{ src: url }])
  const held = heldOnce('rename')
  expect(await catalogIcon(serverIcon(state))).toBe(url)
  expect(held()).toBe(1)
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBe(url)
})

it('drops an earlier disk entry even if the new offer was never visible', async () => {
  const state = connected()
  acceptIcons(state, [{ src: url }])
  expect(await catalogIcon(serverIcon(state))).toBe(url)
  acceptIcons(state, [{ src: url }])
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBe(url)
  acceptIcons(state, [offered])
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it('changes with the offer, tries the next candidate and distinguishes withdrawal from offline', async () => {
  const state = connected()
  acceptIcons(state, [{ src: 'data:image/png;base64,AA==' }, { src: url }])
  const key = serverIcon(state)
  const first = await catalogIcon(key)
  expect(first).toBe(url)
  const other = svg.toString().replace('<circle', '<circle fill="red"')
  acceptIcons(state, [{ src: 'data:image/svg+xml;base64,' + Buffer.from(other).toString('base64') }])
  const second = await catalogIcon(serverIcon(state))
  expect(second).toMatch(/^data:image\/svg\+xml;/)
  expect(second).not.toEqual(first)
  expect(await catalogIcon(key!)).toBeNull()
  expect(await catalogIcon(serverIcon(newServerState({ ...config, headers: { x: 'new' } })))).toBeNull()
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBeTruthy()
  acceptIcons(state, undefined)
  expect(await catalogIcon(serverIcon(state))).toBeNull()
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it('permits only anonymous same-origin HTTPS and shares a download', async () => {
  const state = connected()
  expect(await catalogIcon(offered.src)).toBeNull()
  for (const src of ['file:///tmp/icon', 'http://example.test/a', 'https://other.test/a', 'https://x@example.test/a']) {
    acceptIcons(state, [{ src }])
    expect(await catalogIcon(serverIcon(state))).toBeNull()
  }
  acceptIcons(state, [offered])
  const key = serverIcon(state)
  expect(fetch).not.toHaveBeenCalled()
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(svg), { headers: { 'Content-Type': offered.mimeType } }))
  const [a, b] = await Promise.all([catalogIcon(key), catalogIcon(key)])
  expect(a).toBeTruthy()
  expect(b).toBe(a)
  expect(fetch).toHaveBeenCalledWith(offered.src, { credentials: 'omit', redirect: 'error', signal: expect.anything() })
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('limits the bytes actually streamed, even with no announced length', async () => {
  const state = connected()
  acceptIcons(state, [offered])
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(iconLimit + 1)))
  expect(await catalogIcon(serverIcon(state))).toBeNull()
  expect(await catalogIcon(serverIcon(newServerState(config)))).toBeNull()
})

it.each(['disable', 'remove'])('revokes a stale preview on %s and aborts the current request', async action => {
  const state = connected()
  state.config.sourceType = 'plugin'
  Object.assign(state.config, { [connectorRoot]: plugin, pluginServerName: 'map' })
  expect(await pluginIcon(plugin, undefined)).toBeUndefined()
  const servers = new Map([[config.id, state]])
  const changes = new ConnectorChanges({
    servers, disposed: () => false, consent: { resolve: (c: unknown) => c },
    switchedOff: { set() {}, has: () => true, forget() {} },
    connections: { disconnect: () => teardownServer(state) },
    lazy: { forget() {} }, publication: { notifyChanged() {}, offerNow() {} },
  } as any)
  acceptIcons(state, [offered])
  const key = serverInfo(state, null).iconKey!
  expect(previewKeys(plugin, ['map'])?.serverIcons).toEqual([key])
  let active!: AbortSignal
  vi.mocked(fetch).mockImplementationOnce((_url, opts) => new Promise((_, reject) => {
    active = opts!.signal!
    active.addEventListener('abort', () => reject(new Error('cancelled')))
  }))
  const request = catalogIcon(key)
  await vi.waitFor(() => expect(active).toBeDefined())
  if (action === 'disable') await changes.toggleServer(config.id, false)
  else await changes.removeServer(config.id)
  expect(active.aborted).toBe(true)
  expect(await request).toBeNull()
  expect(await catalogIcon(key!)).toBeNull()
  expect(await catalogIcon(serverInfo(state, null).iconKey!)).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('retains live connector offers and independent local keys through a large list', async () => {
  await writeFile(path.join(plugin, 'icon.svg'), svg)
  const local = await pluginIcon(plugin, undefined)
  const states = Array.from({ length: 100 }, (_, i) => {
    const state = connected()
    state.config.name = 'map' + i
    const inline = Buffer.from(svg.toString() + ' '.repeat(49000) + '<!--' + i + '-->')
    acceptIcons(state, [{ src: 'data:image/svg+xml;base64,' + inline.toString('base64') }])
    return state
  })
  expect(await catalogIcon(serverInfo(states[0]!, null).iconKey!)).toBeTruthy()
  expect(await catalogIcon(local!)).toBeTruthy()
  expect(fetch).not.toHaveBeenCalled()
})

it('uses the same offer on revisits without another GET after a minute', async () => {
  const state = connected()
  acceptIcons(state, [offered])
  vi.mocked(fetch).mockResolvedValueOnce(new Response(new Uint8Array(svg)))
  const key = serverIcon(state)
  expect(await catalogIcon(key)).toBe(url)
  const later = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 65_500)
  try {
    expect(await catalogIcon(key)).toBe(url)
    expect(fetch).toHaveBeenCalledTimes(1)
  } finally { later.mockRestore() }
})
