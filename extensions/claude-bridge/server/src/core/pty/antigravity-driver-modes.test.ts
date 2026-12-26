import { rows, chat } from './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity permission modes, launch flags and native data', { timeout: 120_000 }, () => {
  it.each([
    ['plan', 'plan'],
    ['acceptEdits', 'accept-edits'],
    ['auto', 'auto'],
  ])(
    'launches %s as agy --mode %s, then the debug log and session flags, and reports the modes',
    async (mode, flag) => {
      vi.stubEnv('BRIDGE_CLI_DEBUG_LOG', '')
      const cli = await start({ config: { permissionMode: mode, extraArgs: ['--add-dir', '/fake/extra'] } })
      const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
      expect(argv).toEqual([
        '--mode',
        flag,
        '--model',
        'fake-google-model',
        '--no-server',
        '--log-file',
        path.join(cli.session.settingsDir, 'cli-debug.log'),
        '--add-dir',
        '/fake/extra',
      ])
      const { AGY_PERMISSION_MODES } = await import('./antigravity-launch-modes')
      expect(cli.session.permissionModes).toEqual(AGY_PERMISSION_MODES)
      const { publishClaudePermissions } = await import('./claude-permissions')
      publishClaudePermissions(cli.session)
      expect(cli.messages.filter((m) => m.type === 'session:claude-permissions').at(-1)).toMatchObject({
        available: ['default', 'acceptEdits', 'auto', 'plan'],
        selected: mode,
        requested: mode,
      })
      const { engineModeChangeBlocker } = await import('./permission-modes')
      expect(engineModeChangeBlocker(cli.session, 'bypassPermissions')).toBe('This engine has no such permission mode.')
      expect(engineModeChangeBlocker(cli.session, 'acceptEdits')).toBeUndefined()
      expect(engineModeChangeBlocker(cli.session, 'default')).toBeUndefined()
    },
    40000,
  )

  it("publishes the account's quota windows to the chat's limits row, at start and after a turn", async () => {
    const cli = await start()
    const usages = () => cli.messages.filter((m) => m.type === 'session:usage')
    await expect.poll(() => usages().length, { timeout: 60_000 }).toBeGreaterThan(0)
    expect(usages()[0]).toMatchObject({
      sessionId: cli.session.id,
      usage: {
        engine: 'antigravity',
        model: 'fake-google-model',
        windows: [
          { id: 'seven_day', percent: 25, resetsAt: '2099-01-01T05:00:00.000Z' },
          { id: 'five_hour', percent: 50, resetsAt: '2099-01-01T05:00:00.000Z' },
        ],
      },
    })
    const before = usages().length
    cli.session.pty.write('hello\r')
    await expect.poll(() => usages().length, { timeout: 60_000 }).toBeGreaterThan(before)
  }, 40000)

  it('keeps the title source and journal together when /clear crosses the title poll deadline', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    const { sessionCliControl } = await import('./session-cli-control')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    const first = cli.session.cliConversationId!
    const next = '00000000-0000-4000-8000-000000000003'
    const { prepareAntigravityHome } = await import('./antigravity-home')
    const { default: Database } = await import('better-sqlite3')
    const db = new Database(path.join(prepareAntigravityHome().appDir, 'conversation_summaries.db'))
    try {
      db.exec('CREATE TABLE IF NOT EXISTS conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT)')
      const put = db.prepare('INSERT OR REPLACE INTO conversation_summaries (conversation_id, title) VALUES (?, ?)')
      put.run(first, 'Title A')
      put.run(next, 'Title B')
    } finally {
      db.close()
    }
    const baseline = Date.now() + 1_000_000
    let now = baseline
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    await cli.session.nativeHooks?.('Status', { conversationId: first, agent_state: 'idle' })
    expect(cli.session.sessionTitle).toBe('Title A')
    now = baseline + 1999
    const write = fs.writeFileSync
    let crossed = false
    vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      // The outgoing drain has finished; the incoming drain has not begun.
      if (String(file).endsWith(`.bridge-agy-transcript-${next}.json`)) {
        now = baseline + 2001
        crossed = true
      }
      return write(file, ...args)
    })
    const before = cli.messages.length
    cli.session.pty.write('/clear\r')
    await cli.session.nativeHooks?.('Status', { conversationId: next, agent_state: 'idle' })
    expect(crossed).toBe(true)
    expect(
      cli.messages
        .slice(before)
        .filter((m) => m.type === 'session:title')
        .map((m) => m.title),
    ).toEqual(['', 'Title B'])
    const { nativeTranscriptPath } = await import('../conversation/native-paths')
    const projected = nativeTranscriptPath({ settingsDir: cli.session.settingsDir, nativeId: next })!
    expect(
      rows(projected)
        .filter((r) => r.type === 'ai-title')
        .map((r) => r.aiTitle),
    ).toEqual(['Title B'])
  }, 60000)

  it('follows the native conversation title in the tab and projected history', async () => {
    vi.stubEnv('FAKE_AGY_TITLE', '1')
    const cli = await start()
    for (const text of ['first title', 'renamed title']) {
      cli.session.pty.write(`${text}\r`)
      await expect.poll(() => cli.session.sessionTitle, { timeout: 60_000 }).toBe(`Conversation ${text}`)
      expect(cli.messages.filter((m) => m.type === 'session:title').at(-1)?.title).toBe(`Conversation ${text}`)
      expect(
        rows(cli.projection())
          .filter((r) => r.type === 'ai-title')
          .at(-1)?.aiTitle,
      ).toBe(`Conversation ${text}`)
    }
  }, 40000)
})
