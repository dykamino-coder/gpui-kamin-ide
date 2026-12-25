import { root, chat, runFixtureCase } from './antigravity-test-env.test-support'
import { start, exited } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it as test, vi } from 'vitest'

const it = (name: string, body: () => Promise<void>, timeout: number) => test(name, () => runFixtureCase(body), timeout)

describe('Antigravity permission modes, launch flags and native data', { timeout: 120_000 }, () => {
  it('resumes a conversation in its confirmed acceptEdits mode', async () => {
    const cli = await start()
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end hello')
    const id = cli.session.cliConversationId!
    const { retainModeSelection } = await import('./permission-selections')
    retainModeSelection('fixture', id, 'acceptEdits', [cli.session.settingsDir, id])
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const resumed = await start({ resume: cli.session })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toContain('--conversation')
    expect(argv.slice(argv.indexOf('--mode'), argv.indexOf('--mode') + 2)).toEqual(['--mode', 'accept-edits'])
    expect(resumed.session.state).toBe('running')
    const { publishClaudePermissions } = await import('./claude-permissions')
    publishClaudePermissions(resumed.session)
    expect(resumed.messages.filter((m) => m.type === 'session:claude-permissions').at(-1)).toMatchObject({
      available: ['default', 'acceptEdits', 'auto', 'plan'],
      selected: 'acceptEdits',
    })
  }, 40000)

  it('in plan runs only the gateway tools marked read-only: a write is refused, a read reaches the client', async () => {
    const cli = await start({ config: { permissionMode: 'plan' } })
    const generation = await cli.session.nativeHooks?.('PreToolUse', {
      conversationId: cli.session.cliConversationId,
      toolCall: { id: 'generate', name: 'generate_image', args: { Prompt: 'A hill', ImageName: 'hill' } },
    })
    expect(generation).toMatchObject({ decision: 'deny' })
    cli.session.pty.write('tool write\r')
    await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end tool write')
    expect(cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Write')).toBe(false)
    cli.session.pty.write('tool read\r')
    await expect
      .poll(() => cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Read'), { timeout: 60_000 })
      .toBe(true)
    const { sessionToolReadOnly } = await import('./mcp-session-catalog')
    expect(sessionToolReadOnly(cli.session, 'Read')).toBe(true)
    expect(sessionToolReadOnly(cli.session, 'Bash')).toBe(false)
    // An external tool carries no read-only annotation: plan refuses it.
    expect(sessionToolReadOnly(cli.session, 'ClientLookup')).toBe(false)
    // agy records each request as its "/plan" command; the chat shows the user's text.
    const users = () =>
      fs.existsSync(cli.projection())
        ? chat(cli.projection())
            .filter((row) => row.type === 'user' && row.message.content[0]?.type === 'text')
            .map((row) => row.message.content[0].text)
        : []
    await expect.poll(users, { timeout: 60_000 }).toEqual(['tool write', 'tool read'])
  }, 40000)

  it('in default passes a write to the client permission policy', async () => {
    const cli = await start()
    cli.session.pty.write('tool write\r')
    await expect
      .poll(() => cli.messages.some((m) => m.type === 'mcp:call' && m.toolName === 'Write'), { timeout: 60_000 })
      .toBe(true)
  }, 40000)

  it('runs agy own review by default and refuses a session flag that contradicts the picked mode', async () => {
    const plain = await start()
    const argv = JSON.parse(fs.readFileSync(path.join(plain.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-google-model',
      '--no-server',
      '--log-file',
      path.join(plain.session.settingsDir, 'cli-debug.log'),
    ])
    await expect(
      start({
        dir: path.join(root, 'conflict'),
        config: { permissionMode: 'plan', extraArgs: ['--mode', 'auto'] },
      }),
    ).rejects.toThrow('Conflicting launch flags')
    await expect(
      start({ dir: path.join(root, 'foreign-log'), config: { extraArgs: ['--log-file=/tmp/foreign.log'] } }),
    ).rejects.toThrow('The session owns its Antigravity log file.')
    for (const flag of ['--server', '--no-server=false', '--hub', '--hub-port=4400']) {
      await expect(start({ dir: path.join(root, flag), config: { extraArgs: [flag] } })).rejects.toThrow(
        'owns its Antigravity server mode',
      )
    }
    for (const extraArgs of [['--input-format', 'stream-json'], ['--output-format=stream-json'], ['-p=hello']]) {
      await expect(start({ dir: path.join(root, extraArgs[0]!), config: { extraArgs } })).rejects.toThrow(
        'requires interactive terminal',
      )
    }
  }, 40000)

  it('keeps a mode picked before agy named the conversation for its cold resume', async () => {
    const cli = await start({ config: { permissionMode: 'plan' } })
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 60_000 }).toBeTruthy()
    const { restoredClaudeMode } = await import('./permission-selections')
    expect(
      restoredClaudeMode(cli.session.tokenId, cli.session.cliConversationId!, cli.session.settingsDir, (id) => id),
    ).toBe('plan')
  }, 40000)

  it('deletes a conversation this session directory ran from the shared home, and no other', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 60_000 }).toBeTruthy()
    const id = cli.session.cliConversationId!
    const app = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli')
    await expect.poll(() => fs.existsSync(path.join(app, 'brain', id)), { timeout: 60_000 }).toBe(true)
    const { antigravityDriver } = await import('./antigravity-driver')
    const other = '00000000-0000-4000-8000-000000000000'
    fs.mkdirSync(path.join(app, 'brain', other), { recursive: true })
    // Not this directory's conversation: nothing is run.
    await antigravityDriver.forgetNative!(cli.session.settingsDir, other)
    expect(fs.existsSync(path.join(app, 'brain', other))).toBe(true)
    await expect.poll(() => fs.existsSync(`${cli.projection()}.steps`), { timeout: 60_000 }).toBe(true)
    // As in deleteSessionData, the conversation's session has ended first: on
    // Windows a running agy holds its database open and clean cannot remove it.
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    await antigravityDriver.forgetNative!(cli.session.settingsDir, id)
    expect(fs.existsSync(path.join(app, 'brain', id))).toBe(false)
    expect(fs.existsSync(`${cli.projection()}.steps`)).toBe(false)
    expect(fs.readFileSync(path.join(app, 'fake-cleaned.txt'), 'utf8')).toBe(`${id}\n`)
    // Repeated (agy: "not found"): nothing left to delete, not a failure.
    await antigravityDriver.forgetNative!(cli.session.settingsDir, id)
  }, 40000)

  it('fails the deletion when agy cannot delete the conversation, keeping its data', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 60_000 }).toBeTruthy()
    const id = cli.session.cliConversationId!
    const app = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli')
    await expect.poll(() => fs.existsSync(path.join(app, 'conversations', `${id}.db`)), { timeout: 60_000 }).toBe(true)
    vi.stubEnv('FAKE_AGY_CLEAN_FAIL', '1')
    const { antigravityDriver } = await import('./antigravity-driver')
    await expect(antigravityDriver.forgetNative!(cli.session.settingsDir, id)).rejects.toThrow(
      'Antigravity could not delete this conversation',
    )
    expect(fs.existsSync(path.join(app, 'conversations', `${id}.db`))).toBe(true)
    expect(fs.existsSync(path.join(app, 'brain', id))).toBe(true)
  }, 40000)
})
