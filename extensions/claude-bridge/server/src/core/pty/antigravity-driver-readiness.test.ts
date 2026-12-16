import { root, rows } from './antigravity-test-env.test-support'
import { start, exited } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

it('does not publish initial idle over a first invocation that preceded the status line', async () => {
  vi.stubEnv('FAKE_AGY_NO_INITIAL_STATUS', '1')
  const { PromptFooter } = await import('./prompt-footer')
  const { sessionCliControl } = await import('./session-cli-control')
  const ready = vi.spyOn(PromptFooter.prototype, 'ready').mockReturnValue(false)
  const refresh = vi.spyOn(PromptFooter.prototype, 'refresh')
  const { session, messages } = await start({ prompt: false })
  const conversationId = '00000000-0000-4000-8000-000000000001'
  await session.nativeHooks?.('PreInvocation', { conversationId, invocationNum: 1 })
  const control = sessionCliControl(session)
  expect(control?.liveWork()).toBe('turn')
  messages.length = 0
  refresh.mockClear()
  ready.mockReturnValue(true)
  await expect.poll(() => refresh.mock.calls.length, { timeout: 5000 }).toBeGreaterThan(0)
  expect(messages.some((m) => m.type === 'session:activity' && m.isWorking === false)).toBe(false)
  expect(control?.liveWork()).toBe('turn')
  await session.nativeHooks?.('Stop', { conversationId, fullyIdle: true })
  expect(control?.liveWork()).toBeNull()
}, 30000)

describe('Antigravity engine card', () => {
  it("shows the model list, agy's own quota and default model before any chat, the same model a chat runs", async () => {
    const { antigravityCardDriver } = await import('../engine/card-drivers')
    const { prepareAntigravityHome } = await import('./antigravity-home')
    // The shared account is signed in (agy's token file; invented content).
    fs.writeFileSync(path.join(prepareAntigravityHome().appDir, 'antigravity-oauth-token'), 'fake-token')
    // Before any chat: the model list, agy's `/usage` and its `/model`.
    const first = await antigravityCardDriver.details(true)
    // The card counts model families, the selector's entries, not agy's
    // per-level variants (the fake lists 5 ids in 3 families).
    expect(first).toMatchObject({
      models: 3,
      defaultModel: 'fake-google-model',
      quotas: [
        { label: 'Fake weekly', description: 'Fake models — Fake weekly limit', remaining: 75, limit: 100, unit: '%' },
        { label: 'Fake hourly', description: 'Fake models — 5h', remaining: 50, limit: 100, unit: '%' },
      ],
    })
    expect(Date.parse(first.quotasAt!)).toBeGreaterThan(Date.now() - 60_000)
    // A chat without a model runs the model the card shows.
    const cli = await start({ model: null })
    await expect.poll(() => cli.session.model, { timeout: 15000 }).toBe('fake-google-model')
    // A model picked with agy's own `/model` is what it reports on a refresh.
    const settings = path.join(prepareAntigravityHome().appDir, 'settings.json')
    fs.writeFileSync(settings, JSON.stringify({ model: 'fake-flash' }))
    expect((await antigravityCardDriver.details(true)).defaultModel).toBe('fake-flash')
    // Signed out: the account's quotas go with it.
    const home = await import('./antigravity-home')
    home.observeAntigravitySignIn(false)
    expect(await antigravityCardDriver.details(false)).not.toHaveProperty('quotas')
  }, 40000)

  it("reads the quota buckets of agy's /usage JSON and ignores anything else", async () => {
    const { parseAgyUsage } = await import('./antigravity-usage')
    const answer = {
      num_turns: 0,
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Pool A',
              buckets: [
                { id: 'a_5h', name: 'A 5h', window: '5h', remaining_fraction: 1.2 },
                { id: 'a_x', name: 'A amount only', remaining_amount: 3 },
              ],
            },
          ],
        },
      },
    }
    expect(parseAgyUsage(`Loading...\n${JSON.stringify(answer)}`)).toEqual([
      { label: 'A 5h', description: 'Pool A — 5h', remaining: 100, limit: 100, unit: '%' },
    ])
    expect(parseAgyUsage('not json')).toEqual([])
  })

  it('never waits for or repeats a failing model list in a dashboard poll', async () => {
    const { antigravityCardDriver } = await import('../engine/card-drivers')
    const catalog = await import('./antigravity-catalog')
    // A CLI that cannot list: the account is signed out.
    vi.stubEnv('FAKE_AGY_SIGNED_OUT', '1')
    await expect(catalog.loadAntigravityModels()).rejects.toThrow('unavailable')
    // The CLI lists again, but within 30 s a poll and a read do not start it:
    // they would have found the list.
    vi.stubEnv('FAKE_AGY_SIGNED_OUT', '0')
    const started = Date.now()
    expect(await antigravityCardDriver.details(false)).not.toHaveProperty('models')
    await expect(catalog.loadAntigravityModels()).rejects.toThrow('unavailable')
    expect(Date.now() - started).toBeLessThan(2000)
    // An explicit refresh asks again and the card shows the list.
    expect(await antigravityCardDriver.details(true)).toMatchObject({ models: 3 })
  }, 40000)
})

describe('Antigravity reaches its prompt in a session directory', () => {
  const settingsFile = () => path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'settings.json')

  it('trusts the session directory for its own agy only and never extends the shared list', async () => {
    fs.mkdirSync(path.dirname(settingsFile()), { recursive: true })
    // An operator's own folder and key: the shared file stays exactly as it is.
    const shared = JSON.stringify({ trustedWorkspaces: [path.join(root, 'operator-project')], showTips: true })
    fs.writeFileSync(settingsFile(), shared)
    const a = path.join(root, 'session-a')
    const first = await start({ dir: a })
    // agy opened the folder without its trust question; nothing was typed into one.
    expect(first.output()).not.toContain('trust the contents')
    expect(fs.existsSync(path.join(a, 'fake-dialog-input.txt'))).toBe(false)
    const own = JSON.parse(fs.readFileSync(path.join(a, 'fake-session-settings.json'), 'utf8'))
    expect(own.trustedWorkspaces).toContain(path.resolve(a))
    expect(fs.readFileSync(settingsFile(), 'utf8')).toBe(shared)
  }, 60000)

  it('tells the chat about a question agy asks before its prompt, types nothing into it and stops agy', async () => {
    vi.stubEnv('FAKE_AGY_STARTUP_QUESTION', 'Enable the fake feature?')
    // A CLI held in its question ignores the polite stop: it still ends.
    vi.stubEnv('FAKE_AGY_HOLD_SIGNALS', '1')
    const cli = await start({ prompt: false })
    const exit = exited(cli.session)
    await expect
      .poll(() => cli.messages.find((m) => m.type === 'session:error')?.error, { timeout: 15000 })
      .toContain('("Enable the fake feature?")')
    await exit
    const dir = cli.session.settingsDir
    expect(fs.existsSync(path.join(dir, 'fake-dialog-input.txt'))).toBe(false)
    expect(rows(path.join(dir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
      expect.objectContaining({
        reason: 'question before the prompt',
        kind: 'permission',
        question: 'Enable the fake feature?',
      }),
    )
  }, 40000)

  it('ends a chat whose agy ignores the polite stop when the client ends the session', async () => {
    vi.stubEnv('FAKE_AGY_HOLD_SIGNALS', '1')
    const cli = await start()
    const core = await import('./session-core')
    const exit = exited(cli.session)
    core.destroySession(cli.session.id, 'explicit_end')
    await exit
    expect(core.sessions.has(cli.session.id)).toBe(false)
  }, 40000)
})
