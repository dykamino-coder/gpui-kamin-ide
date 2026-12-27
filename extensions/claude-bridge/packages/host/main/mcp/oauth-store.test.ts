import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const home = vi.hoisted(() => {
  const root = (process.env.TEMP ?? process.env.TMPDIR ?? '/tmp').replace(/[\\/]$/, '')
  return `${root}/oauth-store-${process.pid}-${Date.now()}`
})
vi.mock('vscode', () => ({}))
vi.mock('os', async importOriginal => {
  const real = await importOriginal<typeof import('node:os')>()
  return { ...real, default: { ...real, homedir: () => home }, homedir: () => home }
})
const { deleteTokens, loadTokens, migrateLegacyStore, registrationFor, saveTokens } = await import('./oauth-store')

const file = path.join(home, '.kbridge', 'credentials.json')
const server = { serverName: 'demo', serverUrl: 'https://mcp.example/mcp' }
const others = { pluginSecrets: { 'demo@market': { key: 'synthetic' } } }

beforeEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
})
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

it('keeps the other secrets when a connector signs in and out', async () => {
  fs.writeFileSync(file, JSON.stringify(others))
  await saveTokens(server, { access_token: 'token' })
  expect(loadTokens('https://mcp.example/mcp/')?.access_token).toBe('token')
  await deleteTokens(server.serverUrl)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...others, mcpOAuth: {} })
})

it('keeps a file it cannot read whole beside the new one', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const half = JSON.stringify(others).slice(0, 40)
  fs.writeFileSync(file, half)
  expect(loadTokens(server.serverUrl)).toBeNull()
  await deleteTokens(server.serverUrl)
  expect(fs.readFileSync(file, 'utf8')).toBe(half)
  await saveTokens(server, { access_token: 'token' })
  const kept = fs.readdirSync(path.dirname(file)).find(name => name.startsWith('credentials.json.unreadable-'))!
  expect(fs.readFileSync(path.join(path.dirname(file), kept), 'utf8')).toBe(half)
})

it('gives the client that was registered before, without a sign-in', async () => {
  const entry = { ...server, clientId: 'known', clientSecret: 'synthetic' }
  fs.writeFileSync(file, JSON.stringify({ mcpOAuth: { any: entry } }))
  expect(loadTokens(server.serverUrl)).toBeNull()
  expect(registrationFor('https://mcp.example/mcp/')).toEqual({ clientId: 'known', clientSecret: 'synthetic' })
  expect(registrationFor('https://other.example/mcp')).toBeUndefined()
  await saveTokens(server, { access_token: 'token' })
  expect(loadTokens(server.serverUrl)).toMatchObject({ access_token: 'token', clientId: 'known' })
})

it('starts a new file when there is none', async () => {
  await saveTokens(server, { access_token: 'token' })
  expect(loadTokens(server.serverUrl)?.access_token).toBe('token')
})

it('orders sign-ins and logout across a held credentials replacement and rejects a failed logout', async () => {
  let release!: () => void, ready!: () => void
  const gate = new Promise<void>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { ready = resolve })
  const rename = fs.promises.rename
  const spy = vi.spyOn(fs.promises, 'rename').mockImplementationOnce(async (...args) => {
    ready()
    await gate
    return rename(...args)
  })
  const other = { serverName: 'second', serverUrl: 'https://other.example/mcp' }
  let confirmed = false
  const first = saveTokens(server, { access_token: 'first' }).then(() => { confirmed = true })
  const second = saveTokens(other, { access_token: 'second' })
  const logout = deleteTokens(server.serverUrl)
  try {
    await entered
    expect(confirmed).toBe(false)
    expect(loadTokens(server.serverUrl)).toBeNull()
  } finally { release() }
  await Promise.all([first, second, logout])
  expect(loadTokens(server.serverUrl)).toBeNull()
  expect(loadTokens(other.serverUrl)).toBeTruthy()
  spy.mockRejectedValueOnce(new Error('Disk full'))
  await expect(deleteTokens(other.serverUrl)).rejects.toThrow('Disk full')
  expect(loadTokens(other.serverUrl)).toBeTruthy()
  spy.mockRestore()
})

it('archives the legacy file only after a successful migration, once across concurrent starts', async () => {
  const { app } = await import('@kaminide/host-compat')
  const getPath = vi.spyOn(app, 'getPath').mockReturnValue(home)
  const legacy = path.join(home, 'mcp-oauth-tokens.json')
  const blob = 'b64:' + Buffer.from(JSON.stringify({ access_token: 'synthetic' })).toString('base64')
  fs.writeFileSync(legacy, JSON.stringify({ one: blob }))
  const rename = vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(new Error('Disk full'))
  try {
    await expect(migrateLegacyStore(() => server)).rejects.toThrow('Disk full')
    expect(fs.existsSync(legacy)).toBe(true)
    expect(loadTokens(server.serverUrl)).toBeNull()
    const resolve = vi.fn(() => server)
    const first = migrateLegacyStore(resolve)
    const second = migrateLegacyStore(resolve)
    const logout = deleteTokens(server.serverUrl)
    await Promise.all([first, second, logout])
    expect(resolve).toHaveBeenCalledTimes(1)
    expect(fs.existsSync(legacy + '.migrated')).toBe(true)
    expect(loadTokens(server.serverUrl)).toBeNull()
  } finally {
    getPath.mockRestore()
    rename.mockRestore()
  }
})
