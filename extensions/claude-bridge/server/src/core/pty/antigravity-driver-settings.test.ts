import { root, files, chat, closeServers } from './antigravity-test-env.test-support'
import { start, exited, reloadRuntime } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 30_000 }, () => {
  it('ends the turn without looping and still refuses tools when the Bridge hook route is down', async () => {
    const cli = await start()
    cli.session.pty.write('/relay-down\r')
    cli.session.pty.write('native\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end native')
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-stop-loops'), 'utf8')).toBe('0')
    await expect
      .poll(() => JSON.stringify(chat(cli.projection())), { timeout: 15000 })
      .toContain('Native tool denied by Bridge hook')
  }, 40000)

  it("gives each agy Bridge's settings with --settings and clears an older Bridge's keys from the shared file", async () => {
    const { prepareAntigravityHome, releaseAntigravityHomeForTests, writeAntigravitySessionSettings } =
      await import('./antigravity-home')
    const home = path.join(root, 'sandbox-home')
    const settings = path.join(home, '.gemini', 'antigravity-cli', 'settings.json')
    fs.mkdirSync(path.dirname(settings), { recursive: true })
    const oldSession = path.join(root, 'old-session')
    // What an older Bridge merged in, next to the administrator's own keys and rules.
    fs.writeFileSync(
      settings,
      JSON.stringify({
        showTips: true,
        agentMode: '',
        toolPermission: 'request-review',
        enableTerminalSandbox: false,
        permissions: { allow: ['mcp(bridge/*)', 'mcp(own/*)'], deny: ['command(*)', 'unsandboxed(*)'], ask: [] },
        statusLine: { type: 'command', command: 'replaced below' },
        trustedWorkspaces: ['/operator/project', oldSession],
      }),
    )
    fs.mkdirSync(path.join(home, '.bridge'), { recursive: true })
    fs.writeFileSync(path.join(home, '.bridge', 'trusted-sessions.json'), JSON.stringify({ dirs: [oldSession] }))
    releaseAntigravityHomeForTests()
    try {
      const { statusCommand } = prepareAntigravityHome(home)
      const shared = JSON.parse(fs.readFileSync(settings, 'utf8'))
      expect(shared).toEqual({
        showTips: true,
        permissions: { allow: ['mcp(own/*)'], deny: [], ask: [] },
        statusLine: { type: 'command', command: 'replaced below' },
        trustedWorkspaces: ['/operator/project'],
      })
      expect(statusCommand).toContain('agy-hook-Status')
      const dir = path.join(root, 'sandbox-session')
      fs.mkdirSync(dir, { recursive: true })
      const own = JSON.parse(fs.readFileSync(writeAntigravitySessionSettings(dir), 'utf8'))
      expect(own).toMatchObject({
        enableTerminalSandbox: false,
        toolPermission: 'request-review',
        statusLine: { command: expect.stringContaining('agy-hook-Status') },
        trustedWorkspaces: expect.arrayContaining([path.resolve(dir)]),
      })
      expect(own.permissions.deny).toContain('command(*)')
      expect(JSON.stringify(own)).not.toContain('unsandboxed')
      // The shared file is not touched again.
      expect(JSON.parse(fs.readFileSync(settings, 'utf8'))).toEqual(shared)
    } finally {
      releaseAntigravityHomeForTests()
    }
  })

  it('keeps one sign-in for every session and across a server restart, never inside session data', async () => {
    const home = path.join(root, 'antigravity-home')
    const marker = `FAKE-AGY-CREDENTIAL-${Math.random().toString(36).slice(2)}`
    const first = await start({ dir: path.join(root, 'session-a') })
    expect(first.output()).toContain('signed-out')
    first.session.pty.write(`/login ${marker}\r`)
    await expect.poll(() => first.output(), { timeout: 15000 }).toContain('\r\nsigned-in')
    // A concurrent second chat sees the same account without signing in.
    const second = await start({ dir: path.join(root, 'session-b') })
    expect(second.output()).toContain('signed-in')
    first.session.pty.write('first text\r')
    second.session.pty.write('second text\r')
    await expect.poll(() => first.output(), { timeout: 15000 }).toContain('turn-end first text')
    await expect.poll(() => second.output(), { timeout: 15000 }).toContain('turn-end second text')
    for (const cli of [first, second]) {
      const exit = exited(cli.session)
      cli.session.pty.kill()
      await exit
    }
    // Container recreation: a new server process, the same volume directory.
    await closeServers()
    ;(await import('./antigravity-home')).releaseAntigravityHomeForTests()
    vi.resetModules()
    await reloadRuntime()
    const third = await start({ dir: path.join(root, 'session-c') })
    expect(third.output()).toContain('signed-in')
    const sessionFiles = ['session-a', 'session-b', 'session-c'].flatMap((dir) => files(path.join(root, dir)))
    expect(sessionFiles.length).toBeGreaterThan(0)
    for (const file of sessionFiles) expect(fs.readFileSync(file, 'utf8')).not.toContain(marker)
    // Per-session data stays out of the shared home.
    for (const file of files(home)) expect(fs.readFileSync(file, 'utf8')).not.toContain('fake-local-secret')
    if (process.platform !== 'win32') {
      expect(fs.statSync(home).mode & 0o777).toBe(0o700)
      expect(fs.statSync(path.join(home, '.gemini', 'config', 'hooks.json')).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.join(root, 'session-a', '.bridge-agy-settings.json')).mode & 0o777).toBe(0o600)
      expect(fs.statSync(path.join(root, 'session-a', '.agents', 'mcp_config.json')).mode & 0o777).toBe(0o600)
    }
  }, 60000)
})
