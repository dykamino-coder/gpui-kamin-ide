import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { connectorFiles } from './connectors'
import { takeListed as takeFromSource, testHome } from './home.test-support'
import { listSource } from './transfer'

const { put, json, text, states, keys } = testHome()
const url = 'https://mcp.example.test/mcp'
const bridgeKey = (name: string) => `${name}|${createHash('sha256').update(url).digest('hex').slice(0, 16)}`
const cliKey = 'docs|0123456789abcdef'

it('brings the connectors of every chat and of one folder', async () => {
  put('.claude.json', { oauthAccount: { id: 'x' }, mcpServers: { docs: { type: 'http', url }, both: { command: 'newer' } },
    projects: { 'C:/work': { history: ['a'], mcpServers: { local: { command: 'local', args: ['--fast'] } } } } })
  put('.claude/.claude.json', { mcpServers: { both: { command: 'used' }, off: { command: 'off', disabled: true } } })
  const { items } = await listSource('claude')
  expect(items.map(({ key, description, off }) => [key, description, off])).toEqual([
    ['connector/docs', url, undefined], ['connector/both', 'used', undefined], ['connector/off', 'off', true],
    ['connector/C:/work/local', 'local --fast — for C:/work', undefined]])
  await takeFromSource('claude', ['connector/docs', 'connector/C:/work/local'])
  expect(json('.kbridge/mcp.json')).toEqual({ mcpServers: { docs: { type: 'http', url } },
    projects: { 'C:/work': { mcpServers: { local: { command: 'local', args: ['--fast'] } } } } })
})

it('brings a sign-in made in Bridge when it is chosen, and never one of Claude Code', async () => {
  const mine = { serverName: 'docs', serverUrl: url, accessToken: 'bridge-token', refreshToken: 'r', clientId: 'c' }
  put('.claude.json', { mcpServers: { docs: { type: 'http', url } } })
  put('.claude/.credentials.json', { claudeAiOauth: { accessToken: 'account-token' }, mcpOAuth: { [bridgeKey('docs')]: mine, [cliKey]: { ...mine, accessToken: 'cli-token' } } })
  const { items } = await listSource('claude')
  expect(items.map(({ kind, needs, signInAgain }) => [kind, needs, signInAgain])).toEqual([
    ['connector', undefined, undefined], ['sign-in', ['connector/docs'], undefined]])
  expect(JSON.stringify(items)).not.toContain('token')
  await takeFromSource('claude', items.map(({ key }) => key))
  expect(json('.kbridge/credentials.json').mcpOAuth).toEqual({ [bridgeKey('docs')]: mine })
  expect(await states()).toEqual({ 'connector docs': 'same', 'sign-in docs': 'same' })
})

it('brings the registration of a client with its connector and asks to sign in again', async () => {
  put('.claude.json', { mcpServers: { docs: { type: 'http', url } } })
  put('.claude/.credentials.json', { mcpOAuth: { [cliKey]: { serverName: 'docs', serverUrl: `${url}/`, accessToken: 'cli-token', refreshToken: 'cli-refresh',
    clientId: 'registered', clientSecret: 'hush', discoveryState: { authorizationServerUrl: 'https://auth.example.test' } } } })
  expect((await listSource('claude')).items).toMatchObject([{ key: 'connector/docs', signInAgain: true }])
  await takeFromSource('claude', ['connector/docs'])
  expect(Object.values(json('.kbridge/credentials.json').mcpOAuth)).toEqual([{ serverName: 'docs', serverUrl: `${url}/`,
    clientId: 'registered', clientSecret: 'hush', discoveryState: { authorizationServerUrl: 'https://auth.example.test' } }])
  expect(text('.kbridge/sources.json') + text('.kbridge/mcp.json')).not.toMatch(/hush|cli-/)
})

it('brings what was agreed to about the connectors of projects as one item', async () => {
  put('.claude/settings.json', { enableAllProjectMcpServers: true })
  put('.claude.json', { projects: { 'C:/work': { enabledMcpjsonServers: ['a'], disabledMcpjsonServers: [], hasTrustDialogAccepted: true, lastCost: 3 }, 'C:/other': { lastCost: 1 } } })
  const key = await keys()
  expect(key).toEqual(['setting/project-connectors'])
  await takeFromSource('claude', key)
  expect(json('.kbridge/settings.json')).toEqual({ enableAllProjectMcpServers: true })
  expect(json('.kbridge/mcp.json')).toEqual({ projects: { 'C:/work': { enabledMcpjsonServers: ['a'], hasTrustDialogAccepted: true } } })
  expect(await states()).toEqual({ 'setting Agreements about connectors of projects': 'same' })
})

it('leaves credentials untouched when the connector already has a registration', async () => {
  put('.claude.json', { mcpServers: { docs: { type: 'http', url } } })
  put('.claude/.credentials.json', { mcpOAuth: { [cliKey]: { serverName: 'docs', serverUrl: url, clientId: 'import' } } })
  put('.kbridge/credentials.json', { sourcesSalt: 'fixed', mcpOAuth: { kept: { serverUrl: url, clientId: 'local' } } })
  const rename = vi.spyOn(fs.promises, 'rename')
  try {
    await takeFromSource('claude', ['connector/docs'])
    expect(json('.kbridge/mcp.json').mcpServers.docs.url).toBe(url)
    expect(rename.mock.calls.some(([, to]) => String(to).endsWith('credentials.json'))).toBe(false)
  } finally { rename.mockRestore() }
})

it('imports definitions in order, keeping the last supplied registration', () => {
  const files = connectorFiles((_name, entry) => ({
    entry, notes: [String(entry.command)],
    ...(entry.command === 'first' ? { registration: { clientId: 'registered' } } : {}),
  }), [{ docs: { command: 'first' } }, { docs: { command: 'second' }, skipped: null }])
  expect(files.connectors.mcpServers).toEqual({ docs: { command: 'second' } })
  expect(files.notes?.get('docs')).toEqual(['second'])
  expect(files.credentials.mcpOAuth).toEqual({ docs: { clientId: 'registered' } })
})
