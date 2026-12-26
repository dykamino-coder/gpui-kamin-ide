import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'

describe('codex chat over the Bridge session WebSocket', () => {
  it.each([
    [undefined, 'read-only', 'never', 'readOnly'],
    ['ask', 'danger-full-access', 'never', 'externalSandbox'],
    ['readOnly', 'read-only', 'never', 'readOnly'],
    ['acceptEdits', 'danger-full-access', 'never', 'externalSandbox'],
    ['dontAsk', 'danger-full-access', 'never', 'externalSandbox'],
    ['bypassPermissions', 'danger-full-access', 'never', 'externalSandbox'],
  ])(
    'workspace policy %s reaches thread start and a live turn change',
    async (mode, sandbox, approvalPolicy, type) => {
      const client = await Client.open(port)
      const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
      const calls = () =>
        fs
          .readFileSync(rpcFile, 'utf8')
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line))
      const created = await createChat(client, { engine: 'codex', workspacePermission: mode })
      try {
        expect(
          calls()
            .filter((call) => call.method === 'thread/start')
            .at(-1),
        ).toMatchObject({
          sandbox,
          approvalPolicy,
          instructions: expect.stringContaining('Bridge MCP tools access the user workspace on a remote client host.'),
        })
        // Observe a turn in the opposite mode before restoring the original one.
        const opposite = type === 'readOnly' ? 'bypassPermissions' : 'readOnly'
        client.send({ type: 'session:workspace-permission', sessionId: created.sessionId, mode: opposite })
        await say(client, `opposite ${mode}`, `opposite-${mode}`)
        await client.entry((entry) => text(entry).startsWith(`echo: opposite ${mode}`))
        expect(
          calls()
            .filter((call) => call.method === 'turn/start')
            .at(-1),
        ).toMatchObject({
          approvalPolicy: 'never',
          sandboxPolicy:
            opposite === 'readOnly'
              ? { type: 'readOnly', networkAccess: false }
              : { type: 'externalSandbox', networkAccess: 'enabled' },
        })
        client.send({ type: 'session:workspace-permission', sessionId: created.sessionId, mode: mode ?? 'readOnly' })
        await say(client, `permission ${mode}`, `permission-${mode}`)
        await client.entry((entry) => text(entry).startsWith(`echo: permission ${mode}`))
        expect(
          calls()
            .filter((call) => call.method === 'turn/start')
            .at(-1),
        ).toMatchObject({
          approvalPolicy,
          sandboxPolicy: { type, networkAccess: type === 'readOnly' ? false : 'enabled' },
        })
      } finally {
        await client.end(created.sessionId)
        client.close()
      }
    },
    30_000,
  )

  it('restores workspace policy on a live reattach and a cold thread resume', async () => {
    let client = await Client.open(port)
    const rpcFile = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const calls = () =>
      fs
        .readFileSync(rpcFile, 'utf8')
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line))
    let sessionId = ''
    try {
      const created = await createChat(client, { engine: 'codex', workspacePermission: 'readOnly' })
      sessionId = created.sessionId
      await say(client, 'policy initial', 'policy-initial')
      await client.entry((entry) => text(entry).startsWith('echo: policy initial'))
      const { conversationId } = await client.next((frame) => frame.type === 'session:conversation-id')
      const resume = {
        type: 'session:resume',
        token: 'tok-a',
        protocolVersion: 1,
        cwd: '/work/project',
        conversationId,
      }
      client.close()
      client = await Client.open(port)
      client.send({ ...resume, workspacePermission: 'ask' })
      expect(await client.next((frame) => frame.type === 'session:created')).toMatchObject({
        reattached: true,
        sessionId,
      })
      await say(client, 'policy reattached', 'policy-reattached')
      await client.entry((entry) => text(entry).startsWith('echo: policy reattached'))
      expect(
        calls()
          .filter((call) => call.method === 'turn/start')
          .at(-1),
      ).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
      })
      await client.end(sessionId)
      client.close()
      client = await Client.open(port)
      client.send({ ...resume, workspacePermission: 'acceptEdits' })
      const cold = await client.next((frame) => frame.type === 'session:created')
      sessionId = cold.sessionId
      expect(cold.reattached).not.toBe(true)
      expect(
        calls()
          .filter((call) => call.method === 'thread/resume')
          .at(-1),
      ).toMatchObject({
        sandbox: 'danger-full-access',
        approvalPolicy: 'never',
      })
      await say(client, 'policy resumed', 'policy-resumed')
      await client.entry((entry) => text(entry).startsWith('echo: policy resumed'))
      expect(
        calls()
          .filter((call) => call.method === 'turn/start')
          .at(-1),
      ).toMatchObject({
        approvalPolicy: 'never',
        sandboxPolicy: { type: 'externalSandbox', networkAccess: 'enabled' },
      })
    } finally {
      if (sessionId) await client.end(sessionId)
      client.close()
    }
  }, 30_000)

  it('releases a test-owned socket even after the session registry has retired its binding', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    await client.end(created.sessionId)
    // session:end retires the binding, not its transport. A failed assertion
    // here used to leave a socket that shutdownAll cannot close, blocking the
    // HTTP server's afterAll. The failure hook owns these sockets independently.
    expect(client.ws.readyState).toBe(WebSocket.OPEN)
    await Client.closeAll()
    expect(client.ws.readyState).toBe(WebSocket.CLOSED)
  })

  it('creates a codex chat, streams the answer and writes the normalized transcript', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    expect(created).toMatchObject({
      type: 'session:created',
      engine: 'codex',
      model: 'gpt-fake',
    })
    expect(await client.next((f) => f.type === 'agent:preferences')).toMatchObject({ defaultEngine: 'claude' })

    expect(await say(client, 'hello codex', 'sub-1')).toMatchObject({ state: 'read' })
    const answer = await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: hello codex'))
    expect(answer).toMatchObject({ engine: 'codex', message: { model: 'gpt-fake' } })
    expect(text(answer)).toBe('echo: hello codex [model=gpt-fake effort=medium]')
    const user = await client.entry((e) => e.type === 'user' && text(e) === 'hello codex')
    expect(answer.parentUuid).toBe(user.uuid)

    const conv = await client.next((f) => f.type === 'session:conversation-id')
    const threadId = conv.conversationId
    const stub = await client.next((f) => f.type === 'streaming:entry')
    expect(stub.entry).toMatchObject({ __streaming: true, message: { id: answer.message.id } })
    expect(client.frames.some((f) => f.type === 'streaming:delta' && f.msgId === answer.message.id)).toBe(true)
    const activity = client.frames.filter((f) => f.type === 'session:activity').map((f) => f.isWorking)
    expect(activity).toContain(true)
    expect(activity.at(-1)).toBe(false)

    // The transcript lives where the watcher (and resume lookup) expects it.
    const slugDirs = fs.readdirSync(path.join(state.home, '.claude', 'projects'))
    const file = slugDirs
      .map((d) => path.join(state.home, '.claude', 'projects', d, `${threadId}.jsonl`))
      .find((f) => fs.existsSync(f))!
    const lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines.every((l) => l.engine === 'codex' && l.sessionId === threadId)).toBe(true)
    await vi.waitFor(() => expect(state.sessionTokens.some((p) => p[0] === threadId && p[6] === 'codex')).toBe(true))

    // The lockdown reached the shared app-server.
    const overrides = JSON.parse(
      fs.readFileSync(path.join(state.home, 'codex-home', 'fake-state', 'last-overrides.json'), 'utf8'),
    ) as string[]
    expect(overrides).toContain('features.shell_tool=false')
    expect(overrides).toContain('web_search="live"')
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)
})
