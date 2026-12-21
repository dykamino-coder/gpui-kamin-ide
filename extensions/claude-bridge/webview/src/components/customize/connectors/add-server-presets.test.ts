import { expect, it, vi } from 'vitest'
import { PRESETS, type PresetContext } from './add-server-presets'

it('offers GitHub as a managed read-only stdio connector with browser login', () => {
  const ctx: PresetContext = {
    setName: vi.fn(), setType: vi.fn(), setCommand: vi.fn(), setArgs: vi.fn(), setEnv: vi.fn(),
    setUrl: vi.fn(), setHeaders: vi.fn(), setUseOAuth: vi.fn(), setAuthServerUrl: vi.fn(),
    setClientId: vi.fn(), setClientSecret: vi.fn(), setScope: vi.fn(),
  }
  const github = PRESETS.filter(p => p.key === 'github')
  expect(github).toHaveLength(1)
  github[0]!.apply(ctx)
  expect(ctx.setName).toHaveBeenCalledWith('github')
  expect(ctx.setType).toHaveBeenCalledWith('stdio')
  expect(ctx.setCommand).toHaveBeenCalledWith('kamin:github-mcp-server')
  expect(ctx.setArgs).toHaveBeenCalledWith('stdio,--read-only')
  expect(ctx.setUseOAuth).toHaveBeenCalledWith(false)
  expect(JSON.parse(vi.mocked(ctx.setEnv).mock.calls[0]![0])).toEqual({
    GITHUB_OAUTH_SCOPES: 'repo,read:user',
    GITHUB_TOOLSETS: 'context,repos,pull_requests,issues,actions',
  })
})
