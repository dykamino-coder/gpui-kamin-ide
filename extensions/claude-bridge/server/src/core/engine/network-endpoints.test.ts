import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import {
  antigravityEndpoints,
  antigravityNetwork,
  claudeNetwork,
  codexEndpoints,
  codexNetwork,
} from './network-endpoints'

const hosts = (rows: readonly { url: string }[]) => rows.map((row) => new URL(row.url).host)
it('selects Codex origins from the configured credential mode', () => {
  expect(hosts(codexEndpoints({}))).toEqual(['auth.openai.com', 'chatgpt.com'])
  expect(hosts(codexEndpoints({ auth_mode: 'chatgpt', tokens: {} }))).toEqual(['auth.openai.com', 'chatgpt.com'])
  expect(hosts(codexEndpoints({ OPENAI_API_KEY: 'test-key' }))).toEqual(['api.openai.com'])
  expect(hosts(codexEndpoints({ OPENAI_API_KEY: ' ' }))).not.toContain('api.openai.com')
})
it('selects the personal Antigravity backend only from its persisted consumer discriminator', () => {
  expect(hosts(antigravityEndpoints({ auth_method: 'consumer' }))).toEqual([
    'accounts.google.com',
    'oauth2.googleapis.com',
    'www.googleapis.com',
    'daily-cloudcode-pa.googleapis.com',
  ])
  for (const state of [{}, { token: {} }, { auth_method: 'unknown' }, { auth_method: 'enterprise' }])
    expect(hosts(antigravityEndpoints(state))).toEqual([
      'accounts.google.com',
      'oauth2.googleapis.com',
      'www.googleapis.com',
    ])
})
it('excludes disabled telemetry, installation and unrelated browser services', async () => {
  expect(hosts(await claudeNetwork.endpoints())).toEqual(['api.anthropic.com', 'claude.com', 'platform.claude.com'])
  const rows = [
    ...(await claudeNetwork.endpoints()),
    ...codexEndpoints({}),
    ...antigravityEndpoints({ auth_method: 'consumer' }),
  ]
  expect(rows.every((row) => row.required && row.purpose && !row.purpose.includes('\n'))).toBe(true)
})

it('reads only the configured Bridge homes and tolerates missing or rotating account files', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'network-account-'))
  vi.stubEnv('BRIDGE_CODEX_HOME', path.join(home, 'codex'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', path.join(home, 'agy'))
  const codexFile = path.join(home, 'codex/auth.json')
  const agyFile = path.join(home, 'agy/.gemini/antigravity-cli/antigravity-oauth-token')
  try {
    expect(hosts(await codexNetwork.endpoints())).toEqual(hosts(codexEndpoints({})))
    expect(hosts(await antigravityNetwork.endpoints())).toEqual(hosts(antigravityEndpoints({})))
    await mkdir(path.dirname(codexFile), { recursive: true })
    await mkdir(path.dirname(agyFile), { recursive: true })
    await writeFile(codexFile, JSON.stringify({ OPENAI_API_KEY: 'fixture-only' }))
    await writeFile(agyFile, JSON.stringify({ auth_method: 'consumer', token: 'fixture-only' }))
    expect(hosts(await codexNetwork.endpoints())).toEqual(['api.openai.com'])
    expect(hosts(await antigravityNetwork.endpoints())).toContain('daily-cloudcode-pa.googleapis.com')
    for (const invalid of ['{', '[]', 'null', '42']) {
      await writeFile(codexFile, invalid)
      await writeFile(agyFile, invalid)
      expect(hosts(await codexNetwork.endpoints())).toEqual(hosts(codexEndpoints({})))
      expect(hosts(await antigravityNetwork.endpoints())).toEqual(hosts(antigravityEndpoints({})))
    }
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
