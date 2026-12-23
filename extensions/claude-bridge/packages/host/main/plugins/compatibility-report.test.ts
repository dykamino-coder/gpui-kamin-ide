import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CompatibilityAnswer } from '@kamin/bridge-contracts/plugin-compatibility'
import type { ExternalMcpServerInfo } from '@kamin/bridge-contracts/types'
import { CompatibilityReports } from './compatibility-report'
import { pluginStateChanged } from './plugin-state'

const report = (name: string) => ({
  scope: { kind: 'user' }, plugins: [{ id: `${name}@market`, name, skills: [], hooks: [], agents: [] }], versions: { server: '1', engines: {} },
})
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })
const server = vi.fn<(url: string) => Promise<Response>>()
const announce = vi.fn()
const waiting = vi.fn(async () => [] as never[])
let servers: ExternalMcpServerInfo[]
let config: { serverUrl: string; token: string }
let reports: CompatibilityReports

beforeEach(() => {
  servers = []
  config = { serverUrl: 'ws://bridge.test/ws', token: 'fixture-token' }
  server.mockReset().mockImplementation(async () => json(report('kit')))
  announce.mockReset()
  waiting.mockReset().mockResolvedValue([])
  vi.stubGlobal('fetch', (url: unknown) => server(String(url)))
  reports = new CompatibilityReports({ config: () => config, servers: () => servers, waiting, announce })
})
afterEach(() => {
  reports.dispose()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const known = (answer: CompatibilityAnswer) => {
  if (!('state' in answer)) throw new Error(`no state: ${JSON.stringify(answer)}`)
  return answer
}
const plugins = (answer: CompatibilityAnswer) => known(answer).state.report?.plugins.map(plugin => plugin.name)
/** A server answer that waits for `give`. */
const held = () => {
  let give!: (name: string) => void
  server.mockImplementationOnce(() => new Promise(resolve => { give = name => resolve(json(report(name))) }))
  return (name: string) => give(name)
}

it('says at once that it is reading, then answers a page that has the current version with just that', async () => {
  expect(await reports.ask({ cwd: 'C:\\work', read: 'ready' })).toEqual({ reading: true })
  const first = known(await reports.ask({ cwd: 'C:\\work', read: 'settled' }))
  expect(plugins(first)).toEqual(['kit'])
  expect(server.mock.calls[0]![0]).toMatch(/^http:\/\/bridge\.test\/.*api\/sync\/[0-9a-f]{16}\/compatibility\?cwd=C%3A%5Cwork$/)

  // The server does not answer any more: the page does not wait for it.
  held()
  expect(await reports.ask({ cwd: 'C:\\work', version: first.version, read: 'ready' })).toEqual({ version: first.version, unchanged: true })
  expect(announce).not.toHaveBeenCalled()
})

it('looks for a change it cannot see behind the answer, and announces it', async () => {
  const { version } = known(await reports.ask({ read: 'settled' }))
  server.mockImplementation(async () => json(report('other')))
  expect(await reports.ask({ version, read: 'ready' })).toMatchObject({ unchanged: true })
  await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1))
  expect(plugins(await reports.ask({ version, read: 'settled' }))).toEqual(['other'])
})

it('reads at once what changed on this host, and shows nothing outdated until then', async () => {
  const { version } = known(await reports.ask({ read: 'settled' }))
  const give = held()
  pluginStateChanged('changed')
  expect(await reports.ask({ version, read: 'ready' })).toEqual({ reading: true })
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(2))
  give('approved')
  await vi.waitFor(() => expect(announce).toHaveBeenCalledTimes(1))
  // The page comes back after that: ready, with no wait.
  expect(plugins(await reports.ask({ version, read: 'ready' }))).toEqual(['approved'])
})

it('keeps the report while an upload may have changed it', async () => {
  const { version } = known(await reports.ask({ read: 'settled' }))
  held()
  pluginStateChanged('uploaded')
  expect(await reports.ask({ version, read: 'ready' })).toEqual({ version, unchanged: true })
})

it('never keeps a read that began before the last change', async () => {
  await reports.ask({ read: 'settled' })
  const [older, newer] = [held(), held()]
  pluginStateChanged('changed')
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(2))
  pluginStateChanged('changed')
  older('half')
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(3))
  expect(await reports.ask({ read: 'ready' })).toEqual({ reading: true })
  newer('whole')
  expect(plugins(await reports.ask({ read: 'settled' }))).toEqual(['whole'])
  expect(announce).toHaveBeenCalledTimes(1)
})

it('waits for the upload that a review starts right after it is announced', async () => {
  await reports.ask({ read: 'settled' })
  let uploading = false
  const seen: boolean[] = []
  waiting.mockImplementation(async () => { seen.push(uploading); return [] })
  pluginStateChanged('changed')
  uploading = true
  await reports.ask({ read: 'settled' })
  expect(seen).toEqual([true])
})

it('answers with the failure of the last read, not with the report before it, and reads again on Retry', async () => {
  await reports.ask({ read: 'settled' })
  server.mockRejectedValueOnce(new TypeError('fetch failed'))
  const broken = known(await reports.ask({ read: 'again' }))
  expect(broken.state.report).toBeNull()
  expect(broken.state.error).toContain("Can't reach the Bridge server at http://bridge.test")
  server.mockResolvedValueOnce(json('no route', 404))
  expect(known(await reports.ask({ read: 'again' })).state.error).toBe('The server answered 404.')
  server.mockResolvedValueOnce(json({ ok: true }))
  expect(known(await reports.ask({ read: 'again' })).state.error).toContain('older than this client')
  expect(plugins(await reports.ask({ read: 'again' }))).toEqual(['kit'])
})

it("has the plugins' MCP servers as they are at the answer", async () => {
  const { version } = known(await reports.ask({ read: 'settled' }))
  servers = [{ id: 'm1', name: 'kit-a', pluginName: 'kit', status: 'error' }, { id: 'm2', name: 'own', status: 'connected' }] as never
  expect(known(await reports.ask({ version, read: 'ready' })).state.mcp.map(item => item.id)).toEqual(['m1'])
})

it('keeps one report per account and folder, and says when no server is configured', async () => {
  const { version } = known(await reports.ask({ read: 'settled' }))
  config = { ...config, token: 'another-token' }
  expect(await reports.ask({ version, read: 'ready' })).toEqual({ reading: true })
  config = { serverUrl: '', token: '' }
  expect(known(await reports.ask({ read: 'ready' })).state.error).toContain('Connect to a Bridge server')
})

it('stops reading for a page that has not asked for ten minutes, and past four folders', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  for (const cwd of ['a', 'b', 'c', 'd', 'e']) await reports.ask({ cwd, read: 'settled' })
  server.mockClear()
  pluginStateChanged('uploaded')
  await vi.waitFor(() => expect(server).toHaveBeenCalledTimes(4))
  await reports.ask({ cwd: 'e', read: 'again' })
  server.mockClear()
  vi.setSystemTime(Date.now() + 11 * 60_000)
  pluginStateChanged('uploaded')
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(server).not.toHaveBeenCalled()
})
