import {
  controlStartupDeadlines,
  expireStartupDeadlines,
  pendingStartupDeadlines,
  waitForStartupDeadline,
} from './antigravity-test-clock.test-support'
import { h, rows, chat } from './antigravity-test-env.test-support'
import { start, exited, signIn } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

function expectStoppedBeforeRefusal(messages: { type?: string }[]): void {
  const refusal = messages.findIndex((m) => m.type === 'session:error')
  expect(refusal).toBeGreaterThan(0)
  const activity = messages
    .slice(0, refusal)
    .filter((m) => m.type === 'session:activity')
    .at(-1)
  expect(activity).toMatchObject({ isWorking: false, waiting: false, promptReady: false })
}

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  it('keeps an authenticated chat open when an error or reply links to the documentation', async () => {
    const home = await import('./antigravity-home')
    signIn()
    const cli = await start()
    const message = 'See https://antigravity.google/docs/faq/ for availability'
    cli.session.pty.write(message + '\r')
    await expect
      .poll(() => cli.output().includes('turn-end ') || cli.session.state === 'exited', { timeout: 60_000 })
      .toBe(true)
    expect(cli.messages).not.toContainEqual(expect.objectContaining({ error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }))
    expect(cli.session.state).toBe('running')
    await expect.poll(() => home.antigravityObservedSignIn(), { timeout: 60_000 }).toBe(true)
    cli.session.pty.write('/exit\r')
    await exited(cli.session)
  }, 30000)

  it('keeps a signed-in account and its chat when a message or a reply holds a Google sign-in link', async () => {
    const home = await import('./antigravity-home')
    signIn()
    const cli = await start()
    const link = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=example'
    cli.session.pty.write(`what does ${link} do\r`)
    await expect.poll(cli.output, { timeout: 60_000 }).toContain('turn-end ')
    await expect.poll(() => home.antigravityObservedSignIn(), { timeout: 60_000 }).toBe(true)
    // The console was held back only while agy was asked.
    await expect.poll(() => JSON.stringify(cli.messages), { timeout: 60_000 }).toContain('accounts.google.com')
    expect(cli.session.state).toBe('running')
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
    cli.session.pty.write('/exit\r')
    await exited(cli.session)
  }, 40000)

  it.each([
    ['signed-out', 'output', false],
    ['unverified', 'unverified', null],
  ])(
    'stops a chat at a sign-in link when agy answers %s',
    async (answer, trigger, observed) => {
      const home = await import('./antigravity-home')
      const texts = await import('./antigravity-start')
      signIn()
      vi.stubEnv('FAKE_AGY_LOGIN_STATUS', answer)
      const cli = await start()
      cli.session.pty.write('/auth\r')
      await exited(cli.session)
      const error = observed === false ? home.ANTIGRAVITY_SIGN_IN_REQUIRED : texts.ANTIGRAVITY_SIGN_IN_UNVERIFIED
      expect(cli.messages).toContainEqual(
        expect.objectContaining({
          type: 'session:error',
          error,
          engineRefusal: observed === false ? 'sign-in' : 'unavailable',
        }),
      )
      expect(JSON.stringify(cli.messages)).not.toContain('accounts.google.com')
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ trigger }),
      )
      // A failed check says nothing about the account: later chats still start.
      expect(home.antigravityObservedSignIn()).toBe(observed)
    },
    40000,
  )

  it('never hands a chat the sign-in link: it tells the user to ask an administrator and stops the CLI', async () => {
    const home = await import('./antigravity-home')
    const cli = await start({ deferred: true })
    expect(h.watches).toHaveLength(0)
    cli.session.attachTranscript?.()
    expect(h.watches).toHaveLength(1)
    cli.session.pty.write('/child\r')
    const pidFile = path.join(cli.session.settingsDir, 'fake-child.pid')
    await expect.poll(cli.output, { timeout: 60_000 }).toContain('fake-child-started')
    const pid = Number(fs.readFileSync(pidFile, 'utf8'))
    expect(cli.session.nativeHooks).toBeTypeOf('function')
    const exit = exited(cli.session)
    cli.session.pty.write('/auth\r')
    await exit
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:error', error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }),
    )
    expectStoppedBeforeRefusal(cli.messages)
    // No message carries the link (or any Google sign-in URL) to the chat.
    expect(JSON.stringify(cli.messages)).not.toMatch(/accounts\.google\.com|antigravity\.google\//)
    expect(cli.messages.some((m) => m.type === 'session:engine-auth')).toBe(false)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'), 'utf8')).toContain(
      '"trigger":"output"',
    )
    // An absent token store remains signed out after a metadata refresh.
    expect(home.antigravityAccount()).toEqual({ loggedIn: false, error: null })
    expect(home.antigravityAccount(true)).toEqual({ loggedIn: false, error: null })
    expect(cli.session.nativeHooks).toBeUndefined()
    await expect
      .poll(
        () => {
          try {
            process.kill(pid, 0)
            return true
          } catch {
            return false
          }
        },
        { timeout: 60_000 },
      )
      .toBe(false)
  }, 40000)

  it('honors a successful console status throughout startup and a turn without a known token file', async () => {
    const home = await import('./antigravity-home')
    vi.stubEnv('FAKE_AGY_EXTERNAL_LOGIN', '1')
    home.observeAntigravitySignIn(true, 'admin')
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect.poll(cli.output, { timeout: 60_000 }).toContain('turn-end ')
    expect(home.antigravityAccount(true).loggedIn).toBe(true)
    expect(cli.session.state).toBe('running')
    vi.stubEnv('FAKE_AGY_LOGIN_STATUS', 'signed-out')
    cli.session.pty.write('/auth\r')
    await exited(cli.session)
    expect(home.antigravityObservedSignIn()).toBe(false)
    expect(JSON.stringify(cli.messages)).not.toContain('accounts.google.com')
  }, 30000)

  it('takes the authenticating state agy reports at start as loading a valid token, not as a sign-in request', async () => {
    const home = await import('./antigravity-home')
    signIn()
    const cli = await start()
    // The fake starts as agy 1.5.20 does: authenticating, initializing, idle.
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).length, { timeout: 60_000 })
      .toBe(2)
    expect(cli.session.state).not.toBe('exited')
    expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
    await expect.poll(() => home.antigravityObservedSignIn(), { timeout: 60_000 }).toBe(true)
  }, 40000)

  it('tells a chat whose agy never finishes starting with a token so, and keeps the account state', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-startup-limits')
    signIn()
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    controlStartupDeadlines()
    launch.setAntigravitySignInGraceForTests(300)
    try {
      const cli = await start({ prompt: false })
      const exit = exited(cli.session)
      await expect.poll(cli.output, { timeout: 60_000 }).toContain('fake-auth-stuck')
      await waitForStartupDeadline()
      expireStartupDeadlines()
      await exit
      expect(cli.messages).toContainEqual(
        expect.objectContaining({
          type: 'session:error',
          error: (await import('./antigravity-start')).ANTIGRAVITY_START_UNFINISHED,
        }),
      )
      expectStoppedBeforeRefusal(cli.messages)
      // The refusal promises the receipt: SessionEnd relay keeps the socket
      // until session:closed, which the finalizer sends after the error.
      const refusal = cli.messages.findIndex((m: { type?: string }) => m.type === 'session:error')
      expect(cli.messages[refusal]).toMatchObject({ awaitClosed: true })
      await vi.waitFor(() =>
        expect(cli.messages.slice(refusal)).toContainEqual(expect.objectContaining({ type: 'session:closed' })),
      )
      expect(cli.messages).not.toContainEqual(expect.objectContaining({ error: home.ANTIGRAVITY_SIGN_IN_REQUIRED }))
      expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
        expect.objectContaining({ reason: 'start refusal', trigger: 'start' }),
      )
      // A state alone does not prove a signed-out account: later chats are not locked out.
      expect(home.antigravityObservedSignIn()).not.toBe(false)
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('refuses at once, as signed out, an agy that is authenticating without a token in the shared home', async () => {
    const home = await import('./antigravity-home')
    const launch = await import('./antigravity-startup-limits')
    vi.stubEnv('FAKE_AGY_STUCK_AUTH', '1')
    // A long limit: the refusal must not wait for it.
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
      expectStoppedBeforeRefusal(cli.messages)
      expect(home.antigravityObservedSignIn()).toBe(false)
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)

  it('keeps a started chat that stays quiet, also when a late authenticating status arrives', async () => {
    const launch = await import('./antigravity-startup-limits')
    signIn()
    controlStartupDeadlines()
    launch.setAntigravitySignInGraceForTests(1500)
    try {
      const cli = await start()
      // A token refresh or a stale status run after the start; then nothing more.
      cli.session.pty.write('/auth-stuck\r')
      await expect.poll(cli.output, { timeout: 60_000 }).toContain('fake-auth-stuck')
      expect(pendingStartupDeadlines()).toBe(0)
      expireStartupDeadlines()
      expect(cli.session.state).toBe('running')
      expect(cli.messages.some((m) => m.type === 'session:error')).toBe(false)
      // Only the status line's shapes are recorded, no refusal.
      const diagnostic = path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl')
      expect(
        (fs.existsSync(diagnostic) ? rows(diagnostic) : []).filter(
          (row) =>
            ![
              'status line model',
              'status line cost',
              'status line shape',
              'gateway tool loading',
              'declared tools unknown',
            ].includes(String(row.reason)),
        ),
      ).toEqual([])
    } finally {
      launch.setAntigravitySignInGraceForTests(undefined)
    }
  }, 40000)
})
