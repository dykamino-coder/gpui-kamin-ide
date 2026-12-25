import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  antigravityEndpoints,
  antigravityNetwork,
  claudeEndpoints,
  claudeNetwork,
  codexEndpoints,
  codexNetwork,
} from './network-endpoints'

const hosts = (rows: readonly { url: string }[]) => rows.filter((row) => row.url).map((row) => new URL(row.url).host)
it('matches the installed Antigravity token-information operation and labels each Codex auth operation', () => {
  const tokeninfo = antigravityEndpoints({ auth_method: 'consumer' }, '').find((row) =>
    row.url.includes('www.googleapis.com'),
  )
  expect(tokeninfo).toMatchObject({
    url: 'https://www.googleapis.com/oauth2/v3/tokeninfo',
    method: 'GET',
    genericResponse: true,
  })
  expect(
    codexEndpoints({ auth_mode: 'chatgpt' })
      .filter((row) => new URL(row.url).hostname === 'auth.openai.com')
      .map((row) => row.displayLabel),
  ).toEqual(['Sign-in code', 'Token polling', 'Token exchange'])
})
it('honors explicit Codex mode before stale keys and reports unknown modes', () => {
  expect(hosts(codexEndpoints({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'fixture' }))).toEqual([
    'auth.openai.com',
    'auth.openai.com',
    'auth.openai.com',
    'chatgpt.com',
  ])
  expect(hosts(codexEndpoints({ auth_mode: 'apikey', tokens: {} }))).toEqual(['api.openai.com'])
  expect(hosts(codexEndpoints({ OPENAI_API_KEY: 'fixture' }))).toEqual(['api.openai.com'])
  expect(hosts(codexEndpoints({ tokens: { access_token: 'fixture' } }))).toEqual([
    'auth.openai.com',
    'auth.openai.com',
    'auth.openai.com',
    'chatgpt.com',
  ])
  for (const state of [
    {},
    { auth_mode: 'unknown', OPENAI_API_KEY: 'fixture' },
    { OPENAI_API_KEY: ' ' },
    { tokens: 'invalid' },
    { tokens: [] },
    { tokens: {} },
    { tokens: { access_token: ' ' } },
  ])
    expect(codexEndpoints(state)).toHaveLength(5)
})
const models = ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com']
const model = (rows: ReturnType<typeof antigravityEndpoints>, host: string) =>
  rows.find((row) => row.url && new URL(row.url).host === host)
it.each([
  ['consumer', models[0]!, models[1]!],
  ['business', models[1]!, models[0]!],
])('marks the Antigravity %s model backend in use and keeps the other one listed', (mode, used, other) => {
  const rows = antigravityEndpoints({ auth_method: mode }, '')
  expect(hosts(rows.filter((row) => row.actor === 'server'))).toEqual([
    'oauth2.googleapis.com',
    'www.googleapis.com',
    ...models,
  ])
  expect(model(rows, used)).toMatchObject({ required: true, displayLabel: 'In use' })
  expect(model(rows, used)?.purpose).toContain('Anonymous connectivity check only')
  expect(model(rows, other)).toMatchObject({ required: false, displayLabel: 'Other account type' })
  expect(rows.find((row) => row.actor === 'admin-browser')?.url).toBe('https://accounts.google.com/o/oauth2/auth')
})
it('lists both Antigravity model backends before sign-in, each probed, and Gemini key mode alone', () => {
  expect(hosts(antigravityEndpoints({ auth_method: 'consumer' }, 'fixture'))).toEqual([
    'generativelanguage.googleapis.com',
  ])
  for (const state of [{}, { token: {} }, { auth_method: 'unknown' }]) {
    const rows = antigravityEndpoints(state, '')
    expect(rows.some((row) => row.notice)).toBe(false)
    expect(model(rows, models[0]!)).toMatchObject({ required: true, displayLabel: 'Personal accounts', method: 'POST' })
    expect(model(rows, models[1]!)).toMatchObject({ required: true, displayLabel: 'Business accounts', method: 'POST' })
  }
})
it('lists every Codex and Claude sign-in and model host before sign-in', () => {
  for (const state of [{}, { auth_mode: 'unknown' }, { tokens: {} }]) {
    const rows = codexEndpoints(state)
    expect(rows.some((row) => row.notice)).toBe(false)
    expect(hosts(rows)).toEqual([
      'api.openai.com',
      'auth.openai.com',
      'auth.openai.com',
      'auth.openai.com',
      'chatgpt.com',
    ])
    expect(rows.every((row) => row.required && /accounts$/.test(row.purpose))).toBe(true)
  }
  const claude = claudeEndpoints({}, '')
  expect(claude.some((row) => row.notice)).toBe(false)
  expect(hosts(claude.filter((row) => row.actor === 'server'))).toEqual(['api.anthropic.com', 'platform.claude.com'])
  expect(claude.find((row) => row.actor === 'admin-browser')?.url).toContain('claude.com/cai/oauth/authorize')
})
it('limits Claude cloud connectors to the CLI scope gate and separates browser login', () => {
  const oauth = (scopes: string[]) => claudeEndpoints({ claudeAiOauth: { scopes } }, '')
  expect(hosts(oauth(['user:inference']).filter((row) => row.actor === 'server'))).toEqual([
    'api.anthropic.com',
    'platform.claude.com',
  ])
  expect(oauth([]).find((row) => row.actor === 'admin-browser')?.url).toContain('claude.com')
  const connectors = oauth(['user:mcp_servers']).find((row) => row.url.includes('mcp-proxy'))
  expect(connectors).toMatchObject({ required: false, actor: 'server', purpose: 'Cloud connector authentication' })
  expect(hosts(claudeEndpoints({}, 'fixture'))).toEqual(['api.anthropic.com'])
})
it('declares credential-free working paths and expected statuses for all server addresses', () => {
  const rows = [
    ...claudeEndpoints({ claudeAiOauth: { scopes: ['user:mcp_servers'] } }, ''),
    ...codexEndpoints({ auth_mode: 'chatgpt' }),
    ...codexEndpoints({ auth_mode: 'apikey' }),
    ...antigravityEndpoints({ auth_method: 'consumer' }, ''),
    ...antigravityEndpoints({ auth_method: 'business' }, ''),
    ...antigravityEndpoints({}, 'fixture'),
  ]
  for (const row of rows.filter((row) => row.actor === 'server')) {
    const url = new URL(row.url)
    expect(url.pathname).not.toBe('/')
    expect(url.username + url.password + url.search).toBe('')
    expect(row.expectedStatuses.length).toBeGreaterThan(0)
    for (const status of [429, 500]) expect(row.expectedStatuses).not.toContain(status)
    expect(row.responseChecks?.length).toBeGreaterThan(0)
    expect(row.headers).toEqual({
      ...(row.method === 'POST' ? { 'Content-Type': 'application/json' } : {}),
      ...(url.hostname === 'api.anthropic.com' ? { 'Anthropic-Version': '2023-06-01' } : {}),
    })
    expect(JSON.stringify(row)).not.toContain('fixture')
  }
})
it('reads configured homes and reports missing, invalid or rotating account files for every driver', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'network-account-'))
  vi.stubEnv('BRIDGE_CODEX_HOME', path.join(home, 'codex'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(home, 'agy'))
  vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'))
  vi.stubEnv('GEMINI_API_KEY', '')
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  const fixtures = [
    {
      driver: codexNetwork,
      file: path.join(home, 'codex/auth.json'),
      state: { auth_mode: 'apikey' },
      host: 'api.openai.com',
      unknown: codexEndpoints({}),
    },
    {
      driver: antigravityNetwork,
      file: path.join(home, 'agy/.gemini/antigravity-cli/antigravity-oauth-token'),
      state: { auth_method: 'business' },
      host: 'cloudcode-pa.googleapis.com',
      unknown: antigravityEndpoints({}, ''),
    },
    {
      driver: claudeNetwork,
      file: path.join(home, 'claude/.credentials.json'),
      state: { claudeAiOauth: { scopes: ['user:mcp_servers'] } },
      host: 'mcp-proxy.anthropic.com',
      unknown: claudeEndpoints({}, ''),
    },
  ]
  try {
    for (const { driver, file, state, host, unknown } of fixtures) {
      expect(await driver.endpoints()).toEqual(unknown)
      await mkdir(path.dirname(file), { recursive: true })
      await writeFile(file, JSON.stringify(state))
      expect(hosts(await driver.endpoints())).toContain(host)
      for (const invalid of ['{', '[]', 'null', '42']) {
        await writeFile(file, invalid)
        expect(await driver.endpoints()).toEqual(unknown)
      }
    }
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
