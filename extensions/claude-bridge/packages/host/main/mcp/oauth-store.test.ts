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
const { deleteTokens, loadTokens, saveTokens } = await import('./oauth-store')

const file = path.join(home, '.claude', '.credentials.json')
const server = { serverName: 'demo', serverUrl: 'https://mcp.example/mcp' }
const signIn = { claudeAiOauth: { accessToken: 'synthetic' }, pluginSecrets: { 'demo@market': { key: 'synthetic' } } }

beforeEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
  fs.mkdirSync(path.dirname(file), { recursive: true })
})
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

it('keeps the Claude sign-in when a connector signs in and out', () => {
  fs.writeFileSync(file, JSON.stringify(signIn))
  saveTokens(server, { access_token: 'token' })
  expect(loadTokens('https://mcp.example/mcp/')?.access_token).toBe('token')
  deleteTokens(server.serverUrl)
  expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ ...signIn, mcpOAuth: {} })
})

it('changes nothing in a file it cannot read whole', () => {
  const half = JSON.stringify(signIn).slice(0, 40)
  fs.writeFileSync(file, half)
  expect(loadTokens(server.serverUrl)).toBeNull()
  expect(() => saveTokens(server, { access_token: 'token' })).toThrow('.credentials.json')
  expect(() => deleteTokens(server.serverUrl)).toThrow('.credentials.json')
  expect(fs.readFileSync(file, 'utf8')).toBe(half)
})

it('starts a new file when there is none', () => {
  saveTokens(server, { access_token: 'token' })
  expect(loadTokens(server.serverUrl)?.access_token).toBe('token')
})
