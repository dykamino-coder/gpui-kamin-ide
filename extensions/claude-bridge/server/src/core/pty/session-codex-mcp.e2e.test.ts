import { state, port, app, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it('checks an expanded command through the client before starting a Codex turn', async () => {
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const sync = async (data: Record<string, unknown>) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/sync/${owner}/user`, {
        method: 'POST',
        headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
        body: JSON.stringify(data),
      })
      expect(await response.json()).toMatchObject({ ok: true })
    }
    const client = await Client.open(port)
    client.ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type !== 'hook:execute' || frame.event !== 'UserPromptExpansion') return
      const output =
        frame.payload.command_args === 'private'
          ? { decision: 'block', reason: 'restricted' }
          : { hookSpecificOutput: { additionalContext: 'HOOK-MARK' } }
      client.send({
        type: 'hook:response',
        requestId: frame.requestId,
        result: { exitCode: 0, outcome: 'success', stdout: JSON.stringify(output), stderr: '', durationMs: 1 },
      })
    })
    try {
      await sync({
        commands: { 'audit.md': 'REVIEW $ARGUMENTS' },
        settings: JSON.stringify({
          hooks: { UserPromptExpansion: [{ matcher: 'audit', hooks: [{ type: 'command', command: 'check' }] }] },
        }),
      })
      const created = await createChat(client, {
        engine: 'codex',
        cwd: path.join(state.home, 'audit'),
        codexHookProtocol: 1,
      })
      expect(created.type).toBe('session:created')
      const blocked = await say(client, '/audit private', 'audit-1')
      expect(blocked).toMatchObject({
        rejected: true,
        state: 'cancelled',
        warning: expect.stringContaining('restricted'),
      })
      await say(client, '/audit src', 'audit-2')
      const answer = await client.entry((e) => text(e).startsWith('echo:') && text(e).includes('REVIEW src'))
      expect(text(answer)).toContain('HOOK-MARK')
      expect(client.frames.filter((f) => f.type === 'hook:execute' && f.event === 'UserPromptExpansion')).toHaveLength(
        2,
      )
    } finally {
      client.send({ type: 'session:end' })
      client.close()
      await sync({ settings: '{}', commands: {} })
    }
  }, 30_000)

  it('gates the first Codex MCP tool at the client hook before dispatch and retains post-tool ordering', async () => {
    const { getProjectSyncDir, getUserSyncDir } = await import('../sync/storage')
    const owner = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const cwd = path.join(state.home, 'p') // Also embedded in the Windows session-directory name.
    const project = getProjectSyncDir(owner, cwd)
    const user = getUserSyncDir(owner)
    fs.mkdirSync(project, { recursive: true })
    fs.mkdirSync(user, { recursive: true })
    fs.mkdirSync(cwd, { recursive: true })
    const fixture = path.join(cwd, 'decision.cjs')
    fs.writeFileSync(
      fixture,
      "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: process.argv[2] === 'restricted.txt' ? 'deny' : 'allow' } }))",
    )
    const handler = { type: 'command', command: process.execPath, args: [fixture] }
    const index = path.join(project, 'codex-tool-hooks.json')
    const previous = fs.existsSync(index) ? fs.readFileSync(index) : null
    fs.writeFileSync(
      index,
      JSON.stringify([
        {
          id: 'guard@fixture',
          sourceRoot: cwd,
          hooks: {
            PostToolUse: [{ matcher: 'Read', hooks: [handler] }],
            PostToolUseFailure: [{ matcher: 'Read', hooks: [handler] }],
            PreToolUse: [{ matcher: 'Read|project_sessions_list|read_mcp_resource', hooks: [handler] }],
          },
        },
      ]),
    )
    const projectSettings = path.join(project, 'settings.json')
    fs.writeFileSync(
      projectSettings,
      JSON.stringify({ hooks: { PreToolUse: [{ matcher: 'Grep', hooks: [handler] }] } }),
    )
    const a = await Client.open(port)
    const b = await Client.open(port)
    const hookEvents: string[] = []
    const replies: Promise<void>[] = []
    const execFixture = promisify(execFile)
    a.ws.on('message', (raw) => {
      const frame = JSON.parse(String(raw))
      if (frame.type !== 'hook:execute') return
      hookEvents.push(frame.event)
      replies.push(
        (async () => {
          expect(frame.command).toBe(process.execPath)
          expect(frame.args).toEqual([fixture])
          expect(frame.cwd).toBe(cwd)
          const name = frame.payload.tool_input.file_path ?? 'restricted.txt'
          const output =
            frame.event === 'PreToolUse' ? (await execFixture(process.execPath, [fixture, name], { cwd })).stdout : ''
          a.send({
            type: 'hook:response',
            requestId: frame.requestId,
            result: { exitCode: 0, outcome: 'success', stdout: output, stderr: '', durationMs: 1 },
          })
        })(),
      )
    })
    try {
      const session = await createChat(a, { engine: 'codex', cwd, codexHookProtocol: 1 })
      expect(session.type, session.message ?? session.error).toBe('session:created')
      const { getSession } = await import('./session-core')
      const current = getSession(session.sessionId)!
      const { listSession } = await import('../hooks/registry')
      expect(listSession(current.id).map((h) => [h.event, h.source.kind])).toEqual([
        ['PreToolUse', 'project'],
        ['PreToolUse', 'plugin'],
        ['PostToolUse', 'plugin'],
        ['PostToolUseFailure', 'plugin'],
      ])
      await a.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('project commands'))
      async function call(name: string, args: Record<string, unknown>) {
        const response = await app.request('/mcp/' + current.id, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + current.mcpToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: Date.now(),
            method: 'tools/call',
            params: { name, arguments: args },
          }),
        })
        const body = await response.text()
        const json = JSON.parse(body.startsWith(':') ? body.split('data: ')[1]!.trim() : body)
        return json.result
      }
      expect(await call('Grep', { pattern: 'example' })).toMatchObject({ isError: true })
      expect(await call('Read', { file_path: 'restricted.txt' })).toMatchObject({ isError: true })
      expect(a.mcpCalls).toHaveLength(0)
      expect(await call('project_sessions_list', {})).toMatchObject({ isError: true })
      current.registeredResources = [
        { uri: 'test://fixture/example', rawUri: 'test://fixture/example', name: 'example', serverId: 'fixture' },
      ]
      const resource = await app.request('/mcp/' + current.id, {
        method: 'POST',
        headers: { authorization: 'Bearer ' + current.mcpToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'r',
          method: 'resources/read',
          params: { uri: 'test://fixture/example' },
        }),
      })
      expect((await resource.json()).error.message).toContain('blocked by the hook')
      expect(a.mcpCalls).toHaveLength(0)
      expect(await call('Read', { file_path: 'sample.txt' })).toMatchObject({
        content: [{ type: 'text', text: 'host ran Read' }],
      })
      a.mcpReply = () => ({ isError: true, content: [{ type: 'text', text: 'unavailable fixture' }] })
      expect(await call('Read', { file_path: 'gone.txt' })).toMatchObject({ isError: true })
      expect(a.mcpCalls.map((c) => c.input.file_path)).toEqual(['sample.txt', 'gone.txt'])
      expect(hookEvents).toEqual([
        'PreToolUse',
        'PreToolUse',
        'PreToolUse',
        'PreToolUse',
        'PostToolUse',
        'PreToolUse',
        'PostToolUseFailure',
      ])
      b.send({ type: 'session:create', token: 'tok-b', cwd, engine: 'codex', protocolVersion: 1 })
      const other = await b.next((f) => f.type === 'session:created')
      expect(listSession(other.sessionId)).toEqual([])
      await Promise.all(replies)
    } finally {
      for (const client of [a, b]) {
        client.send({ type: 'session:end' })
        client.close()
      }
      fs.rmSync(projectSettings, { force: true })
      if (previous) fs.writeFileSync(index, previous)
      else fs.rmSync(index, { force: true })
    }
  }, 30_000)

  it('/compact (typed or the Compact button) compacts the codex thread instead of sending a model turn', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'first message', 'k1')
    await client.entry((e) => text(e).startsWith('echo: first message'), 15_000)
    const from = client.frames.length
    // What the Compact button sends: `/compact <hand-off instructions>`.
    const receipt = await say(client, '/compact Summarise HANDOFF-K9 for a fresh agent', 'k2')
    expect(receipt).toMatchObject({ state: 'read' })
    const boundary = await client.entry(
      (e) =>
        e.subtype === 'compact_boundary' &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
      15_000,
    )
    expect(boundary).toMatchObject({ type: 'system', content: 'Conversation compacted' })
    const progress = client.frames
      .slice(from)
      .flatMap((frame) => (frame.type === 'streaming:entry' && frame.entry.__compaction ? [frame.entry] : []))
    expect(progress).toMatchObject([
      { __streaming: true, message: { content: [] } },
      { __streaming: false, message: { content: [] } },
    ])
    expect(progress[0].message.id).toEqual(progress[1].message.id)
    // The thread was never told the command as text, and nothing answered it.
    const mark = client.frames.length
    await say(client, '/fake-recall HANDOFF-K9', 'k3')
    const recall = await client.entry(
      (e) =>
        e.type === 'assistant' &&
        text(e).startsWith('recall:') &&
        client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= mark,
      15_000,
    )
    expect(text(recall)).toBe('recall: nothing about HANDOFF-K9')
    const echoed = client.frames
      .slice(from)
      .flatMap((f) => (f.type === 'jsonl:entries' ? f.entries : []))
      .some((e: Record<string, any>) => text(e).includes('echo: /compact'))
    expect(echoed).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
  })
})
