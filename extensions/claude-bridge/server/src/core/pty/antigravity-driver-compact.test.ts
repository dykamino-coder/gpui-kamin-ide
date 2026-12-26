import { rows } from './antigravity-test-env.test-support'
import { start, exited } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity permission modes, launch flags and native data', { timeout: 120_000 }, () => {
  it('closes a long compact refusal before the next successful receipt (rev59-3)', async () => {
    vi.stubEnv('FAKE_AGY_LONG_REFUSAL', '1')
    const cli = await start()
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'empty', '/compact', 1)
    cli.session.pty.write('/compact\r')
    const receipt = (id: string) => cli.messages.find((m) => m.type === 'session:submission' && m.id === id)
    await expect.poll(() => receipt('empty'), { timeout: 60_000 }).toMatchObject({ state: 'cancelled' })
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end hello')
    trackTerminalCommand(cli.session, 'success', '/compact', 2)
    cli.session.pty.write('/compact\r')
    await expect.poll(() => receipt('success'), { timeout: 60_000 }).toMatchObject({ committed: true })
  }, 40000)

  it('does not attribute an old refusal repaint to a successful compact (rev59-3)', async () => {
    vi.stubEnv('FAKE_AGY_REFUSAL_REPAINT', '1')
    const cli = await start()
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'empty', '/compact', 1)
    cli.session.pty.write('/compact\r')
    const receipts = () => cli.messages.filter((m) => m.type === 'session:submission')
    await expect
      .poll(() => receipts(), { timeout: 60_000 })
      .toContainEqual(expect.objectContaining({ id: 'empty', state: 'cancelled' }))
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end hello')
    trackTerminalCommand(cli.session, 'success', '/compact', 2)
    cli.session.pty.write('/compact\r')
    await expect
      .poll(() => receipts().find((m) => m.id === 'success'), { timeout: 60_000 })
      .toMatchObject({ committed: true })
  }, 40000)

  it('accounts for the tokens of the native compaction step without inventing its model', async () => {
    const cli = await start()
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end hello')
    cli.session.pty.write('/compact\r')
    const compactUsage = () =>
      rows(cli.projection())
        .filter((row) => row.subtype === 'api_usage')
        .at(-1)
    await expect.poll(compactUsage, { timeout: 60_000 }).toMatchObject({
      engine: 'antigravity',
      usageKind: 'service',
      usage: { input_tokens: 3616, cache_read_input_tokens: 21378, output_tokens: 635 },
    })
    expect(compactUsage().model).toBeUndefined()
  }, 40000)

  it('shows the native quota countdown when the quota command has no reset date', async () => {
    vi.stubEnv('FAKE_AGY_QUOTA_COUNTDOWN', '1')
    const before = Date.now()
    const cli = await start()
    cli.session.pty.write('hello\r')
    const windows = () => cli.messages.filter((m) => m.type === 'session:usage').at(-1)?.usage?.windows
    await expect.poll(() => windows()?.every((w: any) => w.resetsAt), { timeout: 60_000 }).toBe(true)
    for (const w of windows()) {
      const delay = w.id === 'seven_day' ? 3600_000 : 600_000
      expect(Date.parse(w.resetsAt)).toBeGreaterThanOrEqual(before + delay)
      expect(Date.parse(w.resetsAt)).toBeLessThanOrEqual(Date.now() + delay)
    }
  }, 40000)

  it("compacts at Claude chats' point and makes it the context meter's 100%", async () => {
    const { autoCompactThreshold } = await import('@kamin/bridge-contracts/auto-compact')
    const cli = await start()
    const point = autoCompactThreshold(null)
    expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-auto-compact.txt'), 'utf8')).toBe(String(point))
    await expect
      .poll(() => cli.messages.find((m) => m.type === 'session:usage')?.usage?.autoCompactAt, { timeout: 60_000 })
      .toBe(point)
  }, 40000)

  it("compacts a model with a window smaller than Bridge's within that window from its next launch", async () => {
    const { autoCompactThreshold } = await import('@kamin/bridge-contracts/auto-compact')
    vi.stubEnv('FAKE_AGY_CONTEXT', '1')
    vi.stubEnv('FAKE_AGY_CONTEXT_SIZE', '200000')
    const cli = await start({ config: { model: 'fake-flash' } })
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end hello')
    await expect
      .poll(() => cli.messages.filter((m) => m.type === 'session:usage').at(-1)?.usage?.contextWindowSize, {
        timeout: 60_000,
      })
      .toBe(200000)
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const next = await start({ config: { model: 'fake-flash' } })
    const point = autoCompactThreshold(200000)
    expect(point).toBeLessThan(autoCompactThreshold(null))
    expect(fs.readFileSync(path.join(next.session.settingsDir, 'fake-auto-compact.txt'), 'utf8')).toBe(String(point))
    await expect
      .poll(() => next.messages.find((m) => m.type === 'session:usage')?.usage?.autoCompactAt, { timeout: 60_000 })
      .toBe(point)
  }, 60000)
})
