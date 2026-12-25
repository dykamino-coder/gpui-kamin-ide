import { h, root, chat } from './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  it("lets a gateway tool call run as long as a Claude chat's, not agy's own 180 s", async () => {
    const cli = await start()
    const config = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, '.agents', 'mcp_config.json'), 'utf8'))
      .mcpServers.bridge
    const { MCP_TOOL_TIMEOUT_MS } = await import('./mcp-call-timeout')
    // agy reads mcp_config.json `timeoutSeconds` (0 or absent: its 180 s default).
    expect(config.timeoutSeconds).toBe(MCP_TOOL_TIMEOUT_MS / 1000)
    expect(config.timeoutSeconds).toBeGreaterThan(180)
  })

  it('gives agy the shared session context with the real client path in the file it reads', async () => {
    const cli = await start({ cwd: 'C:\\Users\\client\\project' })
    const context = fs.readFileSync(path.join(cli.session.settingsDir, 'GEMINI.md'), 'utf8')
    expect(context).toContain('## Working Directory\nC:\\Users\\client\\project')
    expect(context).toContain('Antigravity CLI runs in a Linux container on a server.')
    expect(context).toContain("the CLI's `~/.gemini`")
    expect(context).toContain('## Antigravity CLI runtime')
    expect(context).toContain('`mcp_bridge_`')
    expect(context).not.toContain('mcp__user-tools__')
    // Same source as every engine: the standing rules are one text.
    expect(context).toContain('to the parent via send_message')
    expect(context).not.toContain('team-lead')
    expect(context).toContain('call_mcp_tool')
  }, 40000)

  it('shows a failed turn in the chat history and the error accounting, and ends the turn', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    h.apiErrors.mockClear()
    cli.session.pty.write('fail now\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1), { timeout: 60_000 })
      .toMatchObject({ type: 'system', level: 'error', content: 'RESOURCE_EXHAUSTED (429): fake quota exceeded' })
    // The CLI's error step reaches the chat first; the Stop hook books the error.
    await expect
      .poll(() => h.apiErrors.mock.calls.at(-1)?.at(0), { timeout: 60_000 })
      .toMatchObject({ engine: 'antigravity', errorType: '429', sessionId: cli.session.cliConversationId })
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    // A repeated hook adds no second note; the next turn still works.
    cli.session.pty.write('after error\r')
    await expect
      .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 60_000 })
      .toBe('Fake response: after error')
    expect(chat(cli.projection()).filter((row) => row.level === 'error')).toHaveLength(1)
  }, 40000)

  it('delivers queued /rewind after a synthetic 429 leaves the busy footer until repaint', async () => {
    vi.stubEnv('FAKE_AGY_ERROR_RETAINED_BUSY', '1')
    const cli = await start()
    const { submitTextToSession, writeInputToSession } = await import('./session-io')
    const { sessionCliControl } = await import('./session-cli-control')
    const control = sessionCliControl(cli.session)!
    submitTextToSession(cli.session, 'fail quota', 'quota-turn')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1), { timeout: 60_000 })
      .toMatchObject({ type: 'system', level: 'error', content: 'RESOURCE_EXHAUSTED (429): fake quota exceeded' })
    // The test watcher records its path; feed the rows as the production watcher does.
    control.transcript(chat(cli.projection()))
    await expect.poll(() => control.liveWork(), { timeout: 60_000 }).toBeNull()
    // Reattach must preserve receipts, but must not resurrect a failed turn.
    control.replay()
    expect(cli.messages.findLast((message) => message.type === 'session:activity')).toMatchObject({ isWorking: false })
    submitTextToSession(cli.session, '/rewind', 'rewind-after-quota')
    await expect.poll(cli.output, { timeout: 12000 }).toContain('Rewind Conversation')
    expect(cli.messages.findLast((message) => message.id === 'rewind-after-quota')?.state).not.toBe('queued')
    // The native picker owns Enter; explicitly select the failed request.
    writeInputToSession(cli.session, '\x1b[A')
    writeInputToSession(cli.session, '\r')
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-rewound.txt')), { timeout: 60_000 })
      .toBe(true)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-rewound.txt'), 'utf8')).toBe('0\n')
  }, 40000)

  it("does not end a turn whose output quotes agy's interrupt line", async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('say-interrupted\r')
    await expect
      .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 60_000 })
      .toBe('Fake response: say-interrupted')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    expect(chat(cli.projection()).filter((row) => row.content === 'Interrupted by user')).toHaveLength(0)
  }, 40000)

  // `idle`: agy 1.5.20 live (02.12) sends no Stop hook after Ctrl+C, only its
  // idle status: Bridge's own Ctrl+C plus idle ends the turn. `hook`: Stop
  // USER_CANCELED (docs/hooks).
  // raw: the host's interrupt command or a key in the native console, a bare
  // Ctrl+C as session input instead of the Stop path.
  it.each(['hook', 'idle', 'raw'])(
    'interrupts a running turn (%s end) and keeps the CLI for the next turn',
    async (end) => {
      if (end !== 'hook') vi.stubEnv('FAKE_AGY_CANCEL', 'screen')
      const cli = await start()
      const { sessionCliControl } = await import('./session-cli-control')
      const { interruptClaudeTurn } = await import('./claude-turn')
      const { writeInputToSession } = await import('./session-io')
      cli.session.pty.write('slow\r')
      await expect
        .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-slow.running')), { timeout: 60_000 })
        .toBe(true)
      expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
      if (end === 'raw') writeInputToSession(cli.session, '\x03')
      else
        interruptClaudeTurn(
          cli.session.id,
          () => cli.session,
          (_id, data) => writeInputToSession(cli.session, data),
        )
      await expect
        .poll(() => chat(cli.projection()).at(-1), { timeout: 60_000 })
        .toMatchObject({ type: 'system', level: 'info', content: 'Interrupted by user', interruptedByUser: true })
      await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
      expect(cli.session.state).toBe('running')
      cli.session.pty.write('after interrupt\r')
      await expect
        .poll(() => chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, { timeout: 60_000 })
        .toBe('Fake response: after interrupt')
      expect(chat(cli.projection()).filter((row) => row.content === 'Interrupted by user')).toHaveLength(1)
    },
    40000,
  )

  it('refuses a second server on the same Antigravity home and the operator home', async () => {
    const { prepareAntigravityHome, assertBridgeOwnedAntigravityHome } = await import('./antigravity-home')
    const home = path.join(root, 'antigravity-home')
    prepareAntigravityHome(home)
    const lock = JSON.parse(fs.readFileSync(path.join(home, 'bridge-antigravity.lock'), 'utf8'))
    ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
    // A live server in another container: its heartbeat is fresh.
    fs.writeFileSync(
      path.join(home, 'bridge-antigravity.lock'),
      JSON.stringify({ ...lock, host: 'another-container', pid: 1 }),
    )
    expect(() => prepareAntigravityHome(home)).toThrow('Another Bridge server already uses this Antigravity home')
    expect(() => assertBridgeOwnedAntigravityHome(root, root)).toThrow('operator home')
    expect(() => assertBridgeOwnedAntigravityHome(path.dirname(root), root)).toThrow('operator home')
    expect(() => assertBridgeOwnedAntigravityHome(path.join(root, '.kamin-bridge', 'antigravity'), root)).not.toThrow()
  })
})
