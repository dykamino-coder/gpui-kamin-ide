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
const { deleteTokens, loadTokens, registrationFor, saveTokens } = await import('./oauth-store')

const file = path.join(home, '.kbridge', 'credentials.json')
const server = { serverName: 'demo', serverUrl: 'https://mcp.example/mcp' }
const others = { pluginSecrets: { 'demo@market': { key: 'synthetic' } } }

beforeEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
})
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

it('keeps the other secrets when a connector signs in and out', () => {
  fs.writeFileSync(file, JSON.stringify(others))
  saveTokens(server, { access_token: 'token' })
  expect(loadTokens('https://mcp.example/mcp/')?.access_token).toBe('token')
  deleteTokens(server.serverUrl)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...others, mcpOAuth: {} })
})

it('keeps a file it cannot read whole beside the new one', () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const half = JSON.stringify(others).slice(0, 40)
  fs.writeFileSync(file, half)
  expect(loadTokens(server.serverUrl)).toBeNull()
  deleteTokens(server.serverUrl)
  expect(fs.readFileSync(file, 'utf8')).toBe(half)
  saveTokens(server, { access_token: 'token' })
  const kept = fs.readdirSync(path.dirname(file)).find(name => name.startsWith('credentials.json.unreadable-'))!
  expect(fs.readFileSync(path.join(path.dirname(file), kept), 'utf8')).toBe(half)
})

it('gives the client that was registered before, without a sign-in', () => {
  const entry = { ...server, clientId: 'known', clientSecret: 'synthetic' }
  fs.writeFileSync(file, JSON.stringify({ mcpOAuth: { any: entry } }))
  expect(loadTokens(server.serverUrl)).toBeNull()
  expect(registrationFor('https://mcp.example/mcp/')).toEqual({ clientId: 'known', clientSecret: 'synthetic' })
  expect(registrationFor('https://other.example/mcp')).toBeUndefined()
  saveTokens(server, { access_token: 'token' })
  expect(loadTokens(server.serverUrl)).toMatchObject({ access_token: 'token', clientId: 'known' })
})

it('starts a new file when there is none', () => {
  saveTokens(server, { access_token: 'token' })
  expect(loadTokens(server.serverUrl)?.access_token).toBe('token')
})
