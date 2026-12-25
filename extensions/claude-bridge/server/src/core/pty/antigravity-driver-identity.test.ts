import { h, chat } from './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  it('does not authorize a conversation change when writing Enter to the PTY fails', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    const first = cli.session.cliConversationId
    cli.session.pty.write('/clear')
    h.failEnter = true
    expect(() => cli.session.pty.write('\r')).toThrow('injected Enter failure')
    const unauthorized = '00000000-0000-4000-8000-000000000001'
    await cli.session.nativeHooks?.('Status', { conversationId: unauthorized, agent_state: 'idle' })
    expect(cli.session.cliConversationId).toBe(first)
    h.failEnter = false
    cli.session.pty.write('\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 60_000 }).not.toBe(first)
    expect(cli.session.cliConversationId).not.toBe(unauthorized)
  }, 60000)

  it('retries a failed conversation pointer write and closes tools until publication succeeds', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    const first = cli.session.cliConversationId
    // Deliver only the parser's clear: the hook is controlled deterministically.
    cli.session.pty.write('/clear\r')
    const write = fs.writeFileSync
    const failure = vi.spyOn(fs, 'writeFileSync').mockImplementation((file, ...args) => {
      if (String(file).includes('.bridge-agy-transcript-') && !String(file).includes(String(first)))
        throw new Error('injected pointer failure')
      return write(file, ...args)
    })
    const next = { conversationId: '00000000-0000-4000-8000-000000000002', agent_state: 'idle' }
    await cli.session.nativeHooks?.('Status', next)
    expect(cli.session.cliConversationId).toBe(first)
    const tool = { ...next, toolCall: { id: 'blocked', name: 'mcp_bridge_Read', args: {} } }
    expect(await cli.session.nativeHooks?.('PreToolUse', tool)).toMatchObject({ decision: 'deny' })
    expect(await cli.session.nativeHooks?.('PostToolUse', tool)).toHaveProperty('overwriteResult')
    failure.mockRestore()
    await cli.session.nativeHooks?.('Status', next)
    expect(cli.session.cliConversationId).toBe(next.conversationId)
    expect(await cli.session.nativeHooks?.('PreToolUse', tool)).toMatchObject({ decision: 'auto_approve' })
    expect(
      JSON.parse(
        fs.readFileSync(
          path.join(cli.session.settingsDir, `.bridge-agy-transcript-${next.conversationId}.json`),
          'utf8',
        ),
      ),
    ).toHaveProperty('path')
  }, 60000)

  it('follows the conversation agy names whatever transcript path its hooks report', async () => {
    // On the acceptance server (agy 1.5.21) Bridge refused every hook and status
    // payload: no working state, no transcript, Bridge tools denied.
    vi.stubEnv('FAKE_AGY_REPORTED_TRANSCRIPT', 'chunk')
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('wait for Stop\r')
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-stop.pending')), { timeout: 60_000 })
      .toBe(true)
    expect(sessionCliControl(cli.session)?.liveWork()).not.toBeNull()
    fs.writeFileSync(path.join(cli.session.settingsDir, 'fake-stop.release'), '')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    cli.session.pty.write('tool allow\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: tool allow')
    expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
    expect(JSON.stringify(chat(cli.projection()))).toContain('Client file content')
    const diagnostic = path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl')
    expect(fs.existsSync(diagnostic) ? fs.readFileSync(diagnostic, 'utf8') : '').not.toContain('invalid hook')
  }, 60000)
})
