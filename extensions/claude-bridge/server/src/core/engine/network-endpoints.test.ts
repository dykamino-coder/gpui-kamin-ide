import { expect, it } from 'vitest'
import { antigravityEndpoints, claudeNetwork, codexEndpoints } from './network-endpoints'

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
  expect(hosts(await claudeNetwork.endpoints())).toEqual(['api.anthropic.com', 'claude.ai', 'platform.claude.com'])
  const rows = [
    ...(await claudeNetwork.endpoints()),
    ...codexEndpoints({}),
    ...antigravityEndpoints({ auth_method: 'consumer' }),
  ]
  expect(rows.every((row) => row.required && row.purpose && !row.purpose.includes('\n'))).toBe(true)
})
