import { root } from './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

describe('Antigravity model and effort through its driver', { timeout: 120_000 }, () => {
  it('keeps compatible Low when switching model families there and back', async () => {
    const { antigravityDriver } = await import('./antigravity-driver')
    const session = { model: 'gemini-4-neon-low', effort: 'low', cliConversationId: 'c1' } as PtySession
    const write = vi.fn(() => true)
    for (const family of ['gemini-4-carbon', 'gemini-4-neon']) {
      const result = await antigravityDriver.changeSettings(session, { model: `${family}-high` }, write)
      expect(result).toEqual({ kind: 'restart', model: `${family}-low`, effort: 'low' })
      Object.assign(session, result)
    }
    expect(write).not.toHaveBeenCalled()
  })
  it('starts the pinned agy outside the dev harness, and PATH agy without a pinned path', async () => {
    const catalog = await import('./antigravity-catalog')
    const dev = process.env.BRIDGE_DEV_FAKE_CLI
    try {
      process.env.BRIDGE_DEV_FAKE_CLI = '0'
      process.env.BRIDGE_AGY_CLI = '/usr/local/bin/agy'
      expect(catalog.antigravityProcess().command).toBe('/usr/local/bin/agy')
      expect(catalog.antigravityProcess().prefix).toEqual([])
      delete process.env.BRIDGE_AGY_CLI
      expect(catalog.antigravityProcess().command).toBe(process.platform === 'win32' ? 'agy.cmd' : 'agy')
    } finally {
      delete process.env.BRIDGE_AGY_CLI
      if (dev === undefined) delete process.env.BRIDGE_DEV_FAKE_CLI
      else process.env.BRIDGE_DEV_FAKE_CLI = dev
    }
  })

  it("takes an effort picked before agy is up as a launch flag, also on agy's default model", async () => {
    vi.stubEnv('FAKE_AGY_DEFAULT_MODEL', 'fake-pro-high')
    const { antigravityDriver } = await import('./antigravity-driver')
    // A chat agy has not named yet (still starting): nothing to lose, not refused.
    const starting = {
      model: null,
      effort: null,
      cliConversationId: null,
      isRestarting: false,
    } as unknown as PtySession
    const write = vi.fn(() => true)
    expect(await antigravityDriver.changeSettings(starting, { effort: 'low' }, write)).toEqual({
      kind: 'restart',
      model: null,
      effort: 'low',
    })
    expect(write).not.toHaveBeenCalled()
    // No startup keystrokes before /mcp: a partial /effort can become a real prompt.
    const cli = await start({ model: null, effort: 'low' })
    const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-pro-low',
      '--no-server',
      '--log-file',
      path.join(cli.session.settingsDir, 'cli-debug.log'),
    ])
    expect(cli.output()).not.toContain('/effort')
    await expect.poll(() => cli.session.model, { timeout: 60_000 }).toBe('fake-pro-low')
    expect(cli.session.effort).toBe('low')
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:model-changed', model: 'fake-pro-low', effort: 'low' }),
    )
  }, 40000)

  it('keeps a chat whose default model has no variant for an effort picked before agy named it', async () => {
    // fake-google-model, the fake's default, has no effort variants.
    const cli = await start({ model: null, effort: 'low' })
    await expect.poll(() => cli.session.model, { timeout: 60_000 }).toBe('fake-google-model')
    await new Promise((resolve) => setTimeout(resolve, 1000))
    expect(cli.session.state).toBe('running')
    expect(cli.session.effort).toBeNull()
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
    expect(cli.output()).not.toContain('/effort')
    // The engine card reads the same value.
    expect((await import('./antigravity-default-model')).antigravityDefaultModel()?.id).toBe('fake-google-model')
  }, 40000)

  it("reads agy's default model from its /model command (agy 1.5.21 output)", async () => {
    const { parseAgyModelCommand } = await import('./antigravity-default-model')
    expect(
      parseAgyModelCommand(
        '{"conversation_id":"","status":"SUCCESS","response":"invented-model-high\\tInvented (High)\\n","duration_seconds":0,"num_turns":0,"usage":{"input_tokens":0,"output_tokens":0,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":0},"command":{"name":"model","data":{"id":"invented-model-high","label":"Invented (High)","effort":"high","is_default":false}}}',
      ),
    ).toBe('invented-model-high')
    expect(parseAgyModelCommand('{"status":"ERROR","command":{"name":"model","data":{"id":"x"}}}')).toBeUndefined()
    expect(parseAgyModelCommand('{"status":"SUCCESS","command":{"name":"usage","data":{"id":"x"}}}')).toBeUndefined()
    expect(parseAgyModelCommand('not json')).toBeUndefined()
  })

  it('groups the selector list by model family with its effort levels (agy 1.5.20 names)', async () => {
    const { agyModelEntries } = await import('./antigravity-models')
    const live = [
      { id: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
      { id: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
      { id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
      { id: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
      { id: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
      { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      { id: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
    ]
    expect(agyModelEntries(live, 'gemini-4-neon-high')).toEqual([
      {
        id: 'gemini-4-neon',
        model: 'gemini-4-neon-high',
        displayName: 'Gemini 4 Neon',
        description: '',
        isDefault: true,
        defaultReasoningEffort: 'high',
        reasoningEfforts: ['low', 'high', 'xhigh'],
        // Level → the variant a pick of that level runs: the client switches
        // variants from it without knowing agy's id scheme.
        efforts: { low: 'gemini-4-neon-low', high: 'gemini-4-neon-high', xhigh: 'gemini-4-neon-xhigh' },
      },
      expect.objectContaining({
        id: 'gemini-4-carbon',
        model: 'gemini-4-carbon-medium',
        isDefault: false,
        reasoningEfforts: ['low', 'medium'],
        efforts: { low: 'gemini-4-carbon-low', medium: 'gemini-4-carbon-medium' },
      }),
      expect.objectContaining({
        id: 'gemini-pro-orchestrator-neon',
        model: 'gemini-pro-orchestrator-neon',
        displayName: 'Orchestrator (Neon)',
        defaultReasoningEffort: null,
        reasoningEfforts: [],
        // No levels: an empty map, so the client offers none rather than guessing.
        efforts: {},
      }),
      expect.objectContaining({ id: 'claude-opus-5-5', model: 'claude-opus-5-5-high', displayName: 'Claude Opus 5.5' }),
    ])
  })

  it('answers engine:models from the driver and refuses an engine without a list', async () => {
    const { handleAgentWsMessage } = await import('./session-ws-agent')
    const frames: Array<Record<string, unknown>> = []
    const ws = { readyState: 1, bufferedAmount: 0, send: (f: string) => frames.push(JSON.parse(f)) }
    const deps = { getDefaultEngine: async () => 'claude' as const }
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'antigravity' }, 'tok', deps)
    const reply = frames.find((f) => f.type === 'engine:models')!
    expect(reply.engine).toBe('antigravity')
    expect(reply.error).toBeUndefined()
    expect(reply.models).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'fake-pro', reasoningEfforts: ['low', 'medium', 'high'] }),
        expect.objectContaining({ id: 'fake-flash', model: 'fake-flash' }),
      ]),
    )
    // Without `preferences` the reply is the list alone; the one marked request
    // of a menu opening also carries the engines and their sign-in state.
    expect(frames.some((f) => f.type === 'agent:preferences')).toBe(false)
    frames.length = 0
    const { ClaudeAuthMonitor } = await import('../engine/engine-auth')
    const account = { loggedIn: true, email: null, planType: null, accountType: null, pendingLogin: null, error: null }
    const signedIn = {
      ...deps,
      claude: new ClaudeAuthMonitor({ probe: async () => ({ loggedIn: true }), onChange: () => {} }),
      runtime: () =>
        ({
          availability: async () => ({ available: true, version: '0.160.1', reason: null }),
          accountStatus: async () => account,
          knownAccount: () => account,
        }) as never,
    }
    await handleAgentWsMessage(
      ws as never,
      { type: 'engine:models', engine: 'antigravity', preferences: true },
      'tok',
      signedIn,
    )
    const prefs = frames.find((f) => f.type === 'agent:preferences') as { engines?: Array<{ id: string }> } | undefined
    expect(prefs?.engines?.map((e) => e.id)).toEqual(['claude', 'codex', 'antigravity'])
    frames.length = 0
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'nope' }, 'tok', deps)
    expect(frames.find((f) => f.type === 'engine:models')).toMatchObject({ engine: null, error: 'Unknown engine' })
    frames.length = 0
    await handleAgentWsMessage(ws as never, { type: 'engine:models', engine: 'antigravity' }, null, deps)
    expect(frames.find((f) => f.type === 'engine:models')).toMatchObject({ error: 'Invalid token' })
  })

  it('reads the model list and the fake CLI refuses the flags agy 1.5.20 refuses', async () => {
    const catalog = await import('./antigravity-catalog')
    const { agyVariant } = await import('./antigravity-models')
    expect((await catalog.loadAntigravityModels()).map((m) => m.id)).toContain('fake-pro-medium')
    expect(agyVariant(catalog.cachedAntigravityModels()!, 'fake-pro-high', 'low')).toBe('fake-pro-low')
    expect(agyVariant(catalog.cachedAntigravityModels()!, 'fake-flash', 'low')).toBeNull()
    const { execFile } = await import('node:child_process')
    const cli = catalog.antigravityProcess()
    const run = (args: string[]) =>
      new Promise<string>((resolve) =>
        execFile(cli.command, [...cli.prefix, ...args], { env: cli.env, cwd: root }, (_e, _o, stderr) =>
          resolve(String(stderr)),
        ),
      )
    expect(await run(['--model', 'fake-pro-high', '--effort', 'low'])).toContain(
      '--model fake-pro-high conflicts with --effort=low',
    )
    expect(await run(['--effort', 'turbo'])).toContain('invalid --effort "turbo"')
    expect(await run(['--model', 'fake-flash', '--effort', 'low'])).toContain(
      '--effort is not supported for model "fake-flash"',
    )
  }, 40000)
})
