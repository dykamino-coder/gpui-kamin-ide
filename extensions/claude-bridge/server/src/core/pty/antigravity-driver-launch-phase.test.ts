import { start, signIn } from './antigravity-test-driver.test-support'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ANTIGRAVITY_SETUP_UNFINISHED } from './antigravity-start'
import { launchPhaseOf, launchRefusal, setFirstPromptLimitForTests } from './launch-phase'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 60_000 }, () => {
  afterEach(() => setFirstPromptLimitForTests(undefined))

  for (const stuck of ['silent', 'initializing'] as const) {
    it(`gives held messages back when the CLI setup never reaches its prompt (${stuck})`, async () => {
      const home = await import('./antigravity-home')
      const { submitTextToSession } = await import('./session-io')
      signIn()
      vi.stubEnv('FAKE_AGY_STUCK_START', stuck)
      const cli = await start({ prompt: false })
      const written: string[] = []
      const write = cli.session.pty.write.bind(cli.session.pty)
      cli.session.pty.write = (data: string) => {
        written.push(data)
        write(data)
      }
      submitTextToSession(cli.session, 'first text', 'held-1')
      submitTextToSession(cli.session, 'second text', 'held-2')
      expect(launchPhaseOf(cli.session).phase).toBe('starting')
      // Expire the launch contract after both submissions are held.
      cli.session.createdAt = new Date(0)
      const returned = () => cli.messages.filter((m) => m.type === 'session:submission' && m.rejected)
      await expect.poll(() => returned().map((m) => m.id), { timeout: 60_000 }).toEqual(['held-1', 'held-2'])
      expect(returned()[0]).toMatchObject({
        text: 'first text',
        state: 'cancelled',
        cancelable: false,
        warning: ANTIGRAVITY_SETUP_UNFINISHED,
      })
      // Each message comes back once, and none of them was typed into the CLI.
      expect(returned()).toHaveLength(2)
      expect(written.join('')).not.toMatch(/first text|second text/)
      // The CLI and the shared account are left as they are.
      expect(cli.session.state).toBe('running')
      expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
      expect(home.antigravityObservedSignIn()).not.toBe(false)
      // A later message is not held either: it is told the same at once.
      submitTextToSession(cli.session, 'third text', 'held-3')
      await expect.poll(() => returned().map((m) => m.id), { timeout: 5000 }).toContain('held-3')
    })
  }

  it('ends the launch phase at the first prompt: a running chat is never measured against it', async () => {
    signIn()
    // A limit already past when the first message is written.
    const cli = await start()
    setFirstPromptLimitForTests(1)
    expect(launchRefusal(cli.session, Number.MAX_SAFE_INTEGER)).toBeUndefined()
    expect(launchPhaseOf(cli.session)).toEqual({ phase: 'ready' })
    const { submitTextToSession } = await import('./session-io')
    submitTextToSession(cli.session, 'tool allow', 'running-1')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end tool allow')
    // A token refresh that never ends, and a message written during it.
    cli.session.pty.write('/auth-stuck\r')
    submitTextToSession(cli.session, 'after the refresh began', 'running-2')
    await expect.poll(cli.output, { timeout: 60_000 }).toContain('fake-auth-stuck')
    expect(launchPhaseOf(cli.session)).toEqual({ phase: 'ready' })
    expect(cli.messages.filter((m) => m.type === 'session:submission' && m.rejected)).toEqual([])
    expect(cli.session.state).toBe('running')
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
  })
})
