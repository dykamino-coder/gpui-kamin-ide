import {
  controlStartupDeadlines,
  expireStartupDeadlines,
  pendingStartupDeadlines,
} from './antigravity-test-clock.test-support'
import { failMcpPanel } from './antigravity-test-panel.test-support'
import { rows, chat } from './antigravity-test-env.test-support'
import { start, exited, signIn } from './antigravity-test-driver.test-support'
import { ANTIGRAVITY_PANEL_STUCK } from './antigravity-preparation-errors'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  describe('when loading Bridge tools at the first prompt fails', () => {
    const writes = (session: PtySession) => {
      const seen: string[] = []
      const write = session.pty.write.bind(session.pty)
      session.pty.write = (data: string) => {
        seen.push(data)
        write(data)
      }
      return seen
    }
    const withLimit = async (ms: number, body: () => Promise<void>) => {
      const launch = await import('./antigravity-startup-limits')
      controlStartupDeadlines()
      launch.setAntigravityMcpLoadLimitForTests(ms)
      try {
        await body()
      } finally {
        launch.setAntigravityMcpLoadLimitForTests(undefined)
      }
    }
    it('keeps the gateway row visible during /mcp and then restores the latest compact size', async () => {
      const heights: number[] = []
      const { session } = await start({
        prompt: false,
        registered: ({ pty }) => {
          pty.resize(111, 8)
          const write = pty.write.bind(pty)
          pty.write = (data) => {
            if (String(data).includes('/mcp')) {
              heights.push(pty.rows)
              pty.resize(107, 7)
              heights.push(pty.rows)
            }
            write(data)
          }
        },
      })
      const pty = session.pty
      await expect.poll(() => heights.length, { timeout: 60_000 }).toBe(2)
      expect(Math.min(...heights)).toBeGreaterThan(8)
      await expect.poll(() => [pty.cols, pty.rows], { timeout: 5000 }).toEqual([107, 7])
    })
    it.each(['silent', 'norow', 'stuck'])(
      'returns queued composer messages before a fatal %s startup error',
      async (mode) => {
        vi.stubEnv('FAKE_AGY_MCP_PANEL', mode)
        await withLimit(600, async () => {
          const { submitTextToSession } = await import('./session-io')
          const cli = await start({ prompt: false })
          const seen = writes(cli.session)
          const exit = exited(cli.session)
          for (const id of ['first', 'second']) submitTextToSession(cli.session, 'draft-' + id, id)
          await failMcpPanel(cli, mode)
          await exit
          const fatal = cli.messages.findIndex((m) => m.type === 'session:error')
          expect(fatal).toBeGreaterThan(0)
          expect(seen.join('')).not.toContain('draft-')
          const returned = cli.messages.filter((m) => m.type === 'session:submission' && m.rejected)
          expect(returned).toHaveLength(2)
          for (const [i, id] of ['first', 'second'].entries()) {
            expect(returned[i]).toMatchObject({ id, text: 'draft-' + id, state: 'cancelled', cancelable: false })
            expect(cli.messages.indexOf(returned[i]!)).toBeLessThan(fatal)
          }
        })
      },
    )

    for (const [mode, what] of [
      ['silent', 'no tools/list'],
      ['norow', 'no loaded server row'],
    ] as const) {
      it(`returns the first message unsent when /mcp gives ${what} and the panel closes`, async () => {
        vi.stubEnv('FAKE_AGY_MCP_PANEL', mode)
        await withLimit(600, async () => {
          const { submitTextToSession } = await import('./session-io')
          const cli = await start({ prompt: false })
          const seen = writes(cli.session)
          const exit = exited(cli.session)
          submitTextToSession(cli.session, 'first text')
          await failMcpPanel(cli, mode)
          await exit
          expect(seen.join('')).not.toContain('first text')
          expect(cli.output()).not.toContain('turn-end')
          expect(cli.messages).toContainEqual(
            expect.objectContaining({ type: 'session:output', data: expect.stringContaining('first text') }),
          )
          expect(cli.messages).toContainEqual(
            expect.objectContaining({ type: 'session:error', error: expect.stringContaining('tools were not loaded') }),
          )
          expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
            expect.objectContaining({
              reason: 'bridge tools not loaded before the first message',
              listed: String(mode === 'norow'),
              shown: 'false',
            }),
          )
        })
      }, 40000)
    }

    it('does not type the first message into a /mcp panel that did not close, and says so', async () => {
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'stuck')
      await withLimit(600, async () => {
        const { submitTextToSession } = await import('./session-io')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        const exit = exited(cli.session)
        submitTextToSession(cli.session, 'first text')
        await failMcpPanel(cli, 'stuck')
        await exit
        expect(cli.messages).toContainEqual(
          expect.objectContaining({ type: 'session:error', error: ANTIGRAVITY_PANEL_STUCK }),
        )
        // Three Esc, then nothing: the message never reached the panel.
        expect(seen.filter((data) => data === '\x1b')).toHaveLength(3)
        expect(seen.join('')).not.toContain('first text')
        expect(cli.output()).not.toContain('turn-end')
        // The text is handed back to the chat, not lost.
        expect(cli.messages).toContainEqual(
          expect.objectContaining({ type: 'session:output', data: expect.stringContaining('first text') }),
        )
        expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
          expect.objectContaining({ reason: 'agy panel did not close; first message not sent', listed: 'true' }),
        )
      })
    }, 40000)

    it('reopens a silent first panel once before sending the held message exactly once', async () => {
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'silent-once')
      await withLimit(2400, async () => {
        const { submitTextToSession } = await import('./session-io')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        submitTextToSession(cli.session, 'tool allow', 'delayed-tools')
        await failMcpPanel(cli, 'silent')
        await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end tool allow')
        expect(seen.filter((text) => text.endsWith('/mcp\r'))).toHaveLength(2)
        expect(seen.filter((text) => text.includes('tool allow'))).toHaveLength(1)
        expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
        expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
      })
    })

    it('closes the /mcp panel on a Ctrl+C during the preparation, and the next message reaches a turn with the tools', async () => {
      // The first /mcp gets no tools/list within the limit, so the preparation
      // is still waiting with the panel open when Ctrl+C comes; a later /mcp loads.
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'silent-once')
      await withLimit(10_000, async () => {
        const { submitTextToSession, writeInputToSession } = await import('./session-io')
        const { getSessionInputSnapshot } = await import('./session-input-coordinator')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        await expect.poll(() => seen.some((data) => data.endsWith('/mcp\r')), { timeout: 60_000 }).toBe(true)
        const cancelledAt = Date.now()
        writeInputToSession(cli.session, '\x03')
        // The key stays out of the panel; Bridge closes the panel it opened.
        await expect.poll(() => seen.at(-1), { timeout: 2000 }).toBe('\x1b')
        expect(seen).not.toContain('\x03')
        await expect
          .poll(() => getSessionInputSnapshot(cli.session).activeKind, { timeout: 3000 })
          .not.toBe('preparation')
        expect(Date.now() - cancelledAt).toBeLessThan(5000)
        submitTextToSession(cli.session, 'tool allow')
        // The message reaches a turn, with Bridge's tools: /mcp ran once more before it.
        await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end tool allow')
        expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
        expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-mcp-panel.txt'), 'utf8')).toBe(
          'opened\nopened\n',
        )
        expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
      })
    }, 40000)

    it('stops waiting and writing when the chat ends during the preparation', async () => {
      vi.stubEnv('FAKE_AGY_MCP_PANEL', 'silent')
      await withLimit(2000, async () => {
        const { clearSessionInputState } = await import('./session-input-coordinator')
        const cli = await start({ prompt: false })
        const seen = writes(cli.session)
        const opened = () => seen.findIndex((data) => data.endsWith('/mcp\r'))
        await expect.poll(opened, { timeout: 60_000 }).toBeGreaterThanOrEqual(0)
        // The chat's teardown (session-core) while agy still runs: a write would
        // still reach agy here, and the gateway's limit passes meanwhile.
        clearSessionInputState(cli.session)
        expect(pendingStartupDeadlines()).toBe(0)
        expireStartupDeadlines()
        expect(seen.slice(opened() + 1)).toEqual([])
        expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
        const exit = exited(cli.session)
        cli.session.pty.kill()
        await exit
      })
    }, 40000)
  })

  it('refuses as signed out an agy that reports "Sign in required" without a token in the shared home', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-startup-limits')
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    vi.stubEnv('FAKE_AGY_SIGNING_IN_BLOCKED', '1')
    launch.setAntigravitySignInGraceForTests(60_000)
    try {
      const cli = await start({ prompt: false })
      await exited(cli.session)
      expect(cli.messages).toContainEqual(
        expect.objectContaining({ type: 'session:error', error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }),
      )
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ reason: 'sign-in refusal', trigger: 'token' }),
      )
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('does not take agy\'s "Sign in required" report while it loads a valid token for a question', async () => {
    signIn()
    vi.stubEnv('FAKE_AGY_SIGNING_IN_BLOCKED', '1')
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
  }, 60000)
})
