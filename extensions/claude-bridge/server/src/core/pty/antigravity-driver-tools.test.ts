import { root, files, chat } from './antigravity-test-env.test-support'
import { start, exited } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  it('reads an image offloaded by the native session without granting project file access', async () => {
    const cli = await start()
    const id = cli.session.cliConversationId!
    const settings = JSON.parse(
      fs.readFileSync(path.join(cli.session.settingsDir, '.bridge-agy-settings.json'), 'utf8'),
    )
    expect(settings.permissions.deny).not.toContain('read_file(*)')
    const brain = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'brain')
    const media = path.join(brain, id, '.system_generated', 'steps', '3', 'media_0.png')
    fs.mkdirSync(path.dirname(media), { recursive: true })
    fs.writeFileSync(media, Buffer.from('89504e470d0a1a0a00000000', 'hex'))
    const read = (file: string, name = 'read_file') =>
      cli.session.nativeHooks?.('PreToolUse', {
        conversationId: id,
        toolCall: { id: 'offloaded-image', name, args: { Path: file } },
      })
    expect(await read(media)).toMatchObject({ decision: 'auto_approve' })
    const project = path.join(root, 'project-image.png')
    fs.copyFileSync(media, project)
    expect(await read(project)).toMatchObject({ decision: 'deny' })
    const linked = path.join(path.dirname(media), 'media_1.png')
    fs.symlinkSync(project, linked)
    expect(await read(linked)).toMatchObject({ decision: 'deny' })
    const text = path.join(path.dirname(media), 'media_2.png')
    fs.writeFileSync(text, 'a project file is not an image')
    expect(await read(text)).toMatchObject({ decision: 'deny' })
    expect(await read(media, 'write_file')).toMatchObject({ decision: 'deny' })
    const other = path.join(brain, 'other-conversation', '.system_generated', 'steps', '3', 'media_0.png')
    fs.mkdirSync(path.dirname(other), { recursive: true })
    fs.copyFileSync(media, other)
    expect(await read(other)).toMatchObject({ decision: 'deny' })
    expect(await read(path.dirname(media))).toMatchObject({ decision: 'deny' })

    const generate = (extra: Record<string, unknown>, conversationId = id) =>
      cli.session.nativeHooks?.('PreToolUse', {
        conversationId,
        toolCall: { id: 'generate', name: 'generate_image', args: { Prompt: 'A hill', ImageName: 'hill', ...extra } },
      })
    expect(await generate({})).toMatchObject({ decision: 'auto_approve' })
    expect(await generate({ ImagePaths: [media] })).toMatchObject({ decision: 'auto_approve' })
    for (const file of [project, linked, other, text, 'https://example.org/image.png']) {
      expect(await generate({ ImagePaths: [media, file] })).toMatchObject({ decision: 'deny' })
    }
    for (const args of [{ ImageName: '../hill' }, { ImagePaths: '[]' }, { Path: project }, { Prompt: null }]) {
      expect(await generate(args)).toMatchObject({ decision: 'deny' })
    }
    expect(await generate({}, 'other-conversation')).toMatchObject({ decision: 'deny' })
  }, 60000)

  it("reads the file agy saved this chat's large tool result to, and no other file", async () => {
    // agy 1.5.x on the stand: a large call_mcp_tool result became "The output was
    // large and was saved to: file:///…" and the model's read_file of it was denied.
    const cli = await start()
    const id = cli.session.cliConversationId!
    const brain = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'brain')
    const own = (name: string, conversation = id) =>
      path.join(brain, conversation, '.system_generated', 'steps', '40', name)
    const saved = own('output.txt')
    const other = own('output.txt', 'other-conversation')
    const sibling = own('notes.txt')
    for (const file of [saved, other, sibling]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'a large result')
    }
    const read = (file: string) =>
      cli.session.nativeHooks?.('PreToolUse', {
        conversationId: id,
        toolCall: { id: 'overflow', name: 'read_file', args: { Path: file, StartLine: 1 } },
      })
    expect(await read(saved)).toMatchObject({ decision: 'deny' })
    const journal = path.join(brain, id, '.system_generated', 'logs', 'transcript_full.jsonl')
    fs.mkdirSync(path.dirname(journal), { recursive: true })
    const rows = fs.existsSync(journal) ? fs.readFileSync(journal, 'utf8').trim().split('\n').filter(Boolean) : []
    let index = rows.reduce((max, row) => Math.max(max, JSON.parse(row).step_index + 1), 0)
    const step = (type: string, extra: Record<string, unknown>) =>
      fs.appendFileSync(
        journal,
        `${JSON.stringify({ step_index: index++, source: 'MODEL', type, status: 'DONE', created_at: new Date().toISOString(), ...extra })}\n`,
      )
    const search = { name: 'call_mcp_tool', args: { ServerName: '"bridge"', ToolName: '"project_session_search"' } }
    for (const file of [saved, other]) {
      step('PLANNER_RESPONSE', { tool_calls: [search] })
      step('MCP_TOOL', { content: `The output was large and was saved to: ${pathToFileURL(file).href}` })
    }
    // Read through the journal when the read arrives, not only after the next poll.
    expect(await read(saved)).toMatchObject({ decision: 'auto_approve' })
    expect(await read(pathToFileURL(saved).href)).toMatchObject({ decision: 'auto_approve' })
    // Another chat's file stays denied even when a step of this chat names it.
    expect(await read(other)).toMatchObject({ decision: 'deny' })
    expect(await read(sibling)).toMatchObject({ decision: 'deny' })
    // A link in place of the file no longer reads it.
    fs.rmSync(saved)
    fs.symlinkSync(sibling, saved)
    expect(await read(saved)).toMatchObject({ decision: 'deny' })
  }, 60000)

  it("gives each chat its own current tool schemas from agy's shared folder and leaves none behind", async () => {
    // agy writes the on-demand schemas of every chat of this server into one
    // folder named after the gateway (<appDir>/mcp/bridge, seen on the stand:
    // one write per connect, Read.json = {name, description, parameters}).
    const folder = path.join(root, 'antigravity-home', '.gemini', 'antigravity-cli', 'mcp', 'bridge')
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'Gone.json'), '{"name":"Gone"}') // left by an earlier server
    const cli = await start()
    expect(fs.existsSync(path.join(folder, 'Gone.json'))).toBe(false)
    const { sessionToolCatalog } = await import('./mcp-session-catalog')
    const own = sessionToolCatalog(cli.session).tools.find((tool) => tool.name === 'ClientLookup')!
    // Another chat's agy wrote its own variant and a tool this chat does not have.
    fs.mkdirSync(folder, { recursive: true })
    fs.writeFileSync(path.join(folder, 'ClientLookup.json'), '{"name":"ClientLookup","description":"another chat"}')
    fs.writeFileSync(path.join(folder, 'OtherLookup.json'), '{"name":"OtherLookup"}')
    fs.writeFileSync(path.join(folder, 'instructions.md'), "user-tools run on another chat's machine")
    const id = cli.session.cliConversationId!
    const hook = (event: string, file: string, conversationId = id) =>
      cli.session.nativeHooks?.(event, {
        conversationId,
        toolCall: { id: `schema-${file}`, name: 'read_file', args: { Path: path.join(folder, file) } },
      })
    expect(await hook('PreToolUse', 'OtherLookup.json')).toMatchObject({ decision: 'deny' })
    expect(await hook('PreToolUse', 'ClientLookup.json')).toMatchObject({ decision: 'auto_approve' })
    expect(await hook('PreToolUse', 'instructions.md')).toMatchObject({ decision: 'auto_approve' })
    expect(await hook('PostToolUse', 'ClientLookup.json')).toEqual({
      overwriteResult: JSON.stringify({ name: own.name, description: own.description, parameters: own.inputSchema }),
    })
    expect(await hook('PostToolUse', 'instructions.md')).toEqual({ overwriteResult: cli.session.gatewayInstructions })
    expect(cli.session.gatewayInstructions).toContain('user-tools')
    // A child uses the same MCP session, even though its lifecycle is independent.
    const child = 'aa4ed3cf-807b-4836-a3f1-083f8f80212d'
    expect(await hook('PreToolUse', 'ClientLookup.json', child)).toMatchObject({ decision: 'auto_approve' })
    expect.soft(await hook('PostToolUse', 'ClientLookup.json', child)).toEqual({
      overwriteResult: JSON.stringify({ name: own.name, description: own.description, parameters: own.inputSchema }),
    })
    expect(await hook('PreToolUse', 'instructions.md', child)).toMatchObject({ decision: 'auto_approve' })
    expect.soft(await hook('PostToolUse', 'instructions.md', child)).toEqual({
      overwriteResult: cli.session.gatewayInstructions,
    })
    // Revocation can land while agy is reading a file rewritten by another chat.
    expect(await hook('PreToolUse', 'ClientLookup.json')).toMatchObject({ decision: 'auto_approve' })
    expect(await hook('PreToolUse', 'ClientLookup.json', child)).toMatchObject({ decision: 'auto_approve' })
    cli.session.registeredTools = cli.session.registeredTools.filter((tool) => tool.name !== own.name)
    expect(await hook('PreToolUse', 'ClientLookup.json')).toMatchObject({ decision: 'deny' })
    for (const caller of [id, child]) {
      const output = await hook('PostToolUse', 'ClientLookup.json', caller)
      expect.soft(output).toEqual({ overwriteResult: 'This tool is no longer available in this chat.' })
    }
    expect(await hook('PreToolUse', 'unrelated.png')).toMatchObject({ decision: 'deny' })
    const core = await import('./session-core')
    const exit = exited(cli.session)
    core.destroySession(cli.session.id, 'explicit_end')
    await exit
    await expect.poll(() => fs.existsSync(folder), { timeout: 60_000 }).toBe(false)
  }, 60000)

  it('runs text and client tools, denies native tools, finishes only on Stop and resumes without duplicates', async () => {
    const cli = await start()
    // The shared home is prepared once: hooks, statuses, a resume and another
    // launch never rewrite the files that running agy processes read.
    const home = path.join(root, 'antigravity-home')
    // agy's own conversation data (brain/, conversations/<id>.db) changes with every turn.
    const own = (file: string) =>
      [`${path.sep}brain${path.sep}`, `${path.sep}conversations${path.sep}`].some((dir) => file.includes(dir))
    const shared = () =>
      Object.fromEntries(
        files(home)
          .filter((file) => !own(file) && !file.endsWith('.lock'))
          .map((file) => [file, fs.statSync(file).mtimeMs]),
      )
    const before = shared()
    // Five relays and hooks.json; agy's settings.json is not Bridge's.
    expect(Object.keys(before).length).toBeGreaterThanOrEqual(6)
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).length, { timeout: 60_000 })
      .toBe(2)
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    const dir = cli.session.settingsDir
    cli.session.pty.write('wait for Stop\r')
    await expect.poll(() => fs.existsSync(path.join(dir, 'fake-stop.pending')), { timeout: 60_000 }).toBe(true)
    expect(sessionCliControl(cli.session)?.liveWork()).not.toBeNull()
    fs.writeFileSync(path.join(dir, 'fake-stop.release'), '')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    // Встроенный Read и внешний ClientLookup идут через настоящий шлюз к клиенту.
    for (const command of ['tool allow', 'tool deny', 'tool client', 'native']) {
      cli.session.pty.write(command + '\r')
      await expect
        .poll(() => chat(cli.projection()).at(-1)?.message.content?.[0]?.text, { timeout: 60_000 })
        .toBe(`Fake response: ${command}`)
      await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    }
    expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual([
      'Read',
      'Read',
      'ClientLookup',
    ])
    const saved = chat(cli.projection())
    expect(JSON.stringify(saved)).toContain('Client file content')
    expect(JSON.stringify(saved)).toContain('Denied on client')
    expect(JSON.stringify(saved)).toContain('Native tool denied')
    // The client's built-in tools are marked eager in mcp_config.json and
    // external tools run via call_mcp_tool; projectStep normalizes both to
    // canonical `mcp__bridge__<tool>`, while a denied native tool keeps its name.
    const calls = saved.flatMap((r) => r.message?.content ?? []).filter((b: any) => b.type === 'tool_use')
    expect(calls.map((b: any) => b.name)).toEqual([
      'mcp__bridge__Read',
      'mcp__bridge__Read',
      'mcp__bridge__ClientLookup',
      'run_command',
    ])
    const exit = exited(cli.session)
    cli.session.pty.write('/exit\r')
    await exit
    const resumed = await start({ resume: cli.session })
    expect(chat(resumed.projection())).toEqual(saved)
    resumed.session.pty.write('after resume\r')
    await expect.poll(() => chat(resumed.projection()).length, { timeout: 60_000 }).toBe(saved.length + 2)
    expect(chat(resumed.projection()).slice(0, saved.length)).toEqual(saved)
    resumed.session.pty.write('tool deny\r')
    await expect.poll(() => resumed.messages.filter((m) => m.type === 'mcp:call').length, { timeout: 60_000 }).toBe(1)
    await expect.poll(() => sessionCliControl(resumed.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    expect(JSON.stringify(chat(resumed.projection()).slice(saved.length + 2))).toContain('Denied on client')
    expect(shared()).toEqual(before)
    // Completed turns are the observed proof of the shared sign-in.
    expect((await import('./antigravity-home')).antigravityAccount().loggedIn).toBe(true)
  }, 60000)

  it.each([false, true])(
    'gives the first message of a new and resumed agy Bridge tools, missing startup status=%s',
    async (missingStatus) => {
      if (missingStatus) vi.stubEnv('FAKE_AGY_NO_INITIAL_STATUS', '1')
      // agy loads its MCP servers for /mcp or while a turn is prepared, and that
      // turn does not wait for them (fake-antigravity.mjs, as agy 1.5.20 live).
      const { submitTextToSession } = await import('./session-io')
      const first = async (resume?: PtySession) => {
        const cli = await start({ resume, prompt: false })
        // Sent at once, before agy's prompt: Bridge holds it until /mcp loaded the gateway.
        submitTextToSession(cli.session, 'tool allow')
        // A resumed chat already ends with the same answer: its turn ends with Stop.
        await expect.poll(() => cli.output(), { timeout: 60_000 }).toContain('turn-end tool allow')
        expect(chat(cli.projection()).at(-1)?.message.content?.[0]?.text).toBe('Fake response: tool allow')
        expect(cli.messages.filter((m) => m.type === 'mcp:call').map((m) => m.toolName ?? m.name)).toEqual(['Read'])
        expect(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-mcp-panel.txt'), 'utf8')).toBe(
          resume ? 'opened\nopened\n' : 'opened\n',
        )
        return cli
      }
      const cli = await first()
      const exit = exited(cli.session)
      cli.session.pty.write('/exit\r')
      await exit
      const resumed = await first(cli.session)
      expect(JSON.stringify(chat(resumed.projection()))).not.toContain('No Bridge MCP tools')
      expect(cli.messages.concat(resumed.messages).filter((m) => m.type === 'session:error')).toEqual([])
    },
    60000,
  )
})
