import { state, port, runtimeMod, newRuntime, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it('stays busy between the in-progress receipt and a delayed turn/started', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'codex' })
      const from = client.frames.length
      await say(client, 'fixture delayed start', 'early-rpc')
      const read = await client.next(
        (f) => f.type === 'session:submission' && f.id === 'early-rpc' && f.state === 'read',
        10_000,
        from,
      )
      const frames = client.frames.slice(from, client.frames.indexOf(read))
      expect(frames.filter((f) => f.type === 'session:activity').at(-1)).toMatchObject({
        isWorking: true,
        promptReady: false,
      })
      await client.next(
        (f) => f.type === 'session:activity' && !f.isWorking && f.promptReady,
        10_000,
        client.frames.indexOf(read),
      )
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 30_000)

  it('a lone Escape typed in the console stops the turn; an escape sequence does not', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, '/fake-slow', 'esc-1')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    const interrupted = (e: any) => e.type === 'system' && e.interruptedByUser === true
    const from = client.frames.length
    // Arrow keys and other sequences start with ESC; only Escape itself stops.
    client.send({ type: 'session:input', data: '\x1b[A' })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(client.frames.slice(from).some((f: any) => f.type === 'jsonl:entries' && f.entries?.some(interrupted))).toBe(
      false,
    )
    client.send({ type: 'session:input', data: '\x1b' })
    await client.entry(interrupted)
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)

  it('a message sent during a turn waits for its end; the clarification steers it in; Escape returns the rest', async () => {
    vi.stubEnv('CLAUDE_PROXY_DISABLE_SEND_CUT_IN', '1') // Send now on request (the old way)
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    const rpc = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
    const calls = (method: string) =>
      fs
        .readFileSync(rpc, 'utf8')
        .split('\n')
        .filter((line) => line.includes(`"method":"${method}"`)).length
    const receipt = (id: string, state: string, from = 0) =>
      client.next((f) => f.type === 'session:submission' && f.id === id && f.state === state, 10_000, from)
    await say(client, '/fake-slow', 'slow-1')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    const starts = calls('turn/start')
    const steers = calls('turn/steer')
    // As in a Claude or Antigravity chat: it waits, nothing reaches the thread.
    client.send({ type: 'session:submitText', data: 'after the turn', submissionId: 'later' })
    expect(await receipt('later', 'queued')).toMatchObject({ cancelable: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect([calls('turn/start'), calls('turn/steer')]).toEqual([starts, steers])
    // The clarification goes into the running turn (codex turn/steer).
    client.send({ type: 'session:submitText', data: 'clarify now', submissionId: 'steer' })
    client.send({ type: 'session:submission-action', id: 'steer', action: 'steer' })
    await receipt('steer', 'read')
    expect([calls('turn/start'), calls('turn/steer')]).toEqual([starts, steers + 1])
    for (const [id, message] of [
      ['slow-1', '/fake-slow'],
      ['steer', 'clarify now'],
    ]) {
      const row = await client.entry((e) => e.type === 'user' && text(e) === message)
      const saved = await client.next((f) => f.type === 'session:submission' && f.id === id && f.committed)
      expect(saved).toMatchObject({ state: 'read', uuid: row.uuid, text: message })
    }
    // Stop ends the turn: the waiting message runs as its own turn.
    client.send({ type: 'session:interrupt' })
    await receipt('later', 'read')
    await client.entry((e) => text(e).startsWith('echo: after the turn'))
    expect(calls('turn/start')).toBe(starts + 1)
    // Escape takes back what still waits; it is never sent.
    await say(client, '/fake-slow', 'slow-2')
    const mark = client.frames.length
    client.send({ type: 'session:submitText', data: 'take it back', submissionId: 'back' })
    await receipt('back', 'queued', mark)
    client.send({ type: 'session:interrupt', returnQueue: true })
    expect(await receipt('back', 'cancelled', mark)).toMatchObject({ rejected: true })
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(client.entries().some((e) => text(e).includes('take it back'))).toBe(false)
    client.send({ type: 'session:end' })
    client.close()
    vi.unstubAllEnvs()
  }, 30_000)

  it('publishes the account window on admission before any model turn', async () => {
    const client = await Client.open(port)
    const created = await createChat(client, { engine: 'codex' })
    const frame = await client.next((f) => f.type === 'session:usage' && f.usage.engine === 'codex')
    expect(client.frames.indexOf(created)).toBeLessThan(client.frames.indexOf(frame))
    expect(frame.usage.windows).toEqual([expect.objectContaining({ percent: 17 })])
    client.send({ type: 'session:end' })
    client.close()
  })

  it('applies a model-supported deployment default to a fresh chat and its first turn', async () => {
    vi.stubEnv('BRIDGE_CODEX_DEFAULT_EFFORT', 'xhigh')
    try {
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime({ FAKE_CODEX_EXTENDED_DEFAULT_EFFORTS: '1' }))
      const client = await Client.open(port)
      const created = await createChat(client, { engine: 'codex' })
      expect(created).toMatchObject({ model: 'gpt-fake', effort: 'xhigh' })
      await say(client, 'first request', 'configured-default')
      await client.entry((e) => e.subtype === 'codex_turn_request' && e.requestedEffort === 'xhigh')
      client.send({ type: 'session:end' })
      client.close()
      await runtimeMod.codexRuntime().close()
      runtimeMod.setCodexRuntimeForTests(newRuntime())
      const limited = await Client.open(port)
      expect(await createChat(limited, { engine: 'codex' })).toMatchObject({ effort: 'medium' })
      limited.send({ type: 'session:end' })
      limited.close()
    } finally {
      vi.unstubAllEnvs()
    }
  }, 30_000)

  it('feeds Bridge Console a live log of the thread and replays it to a reattached client', async () => {
    const consoleText = (c: Client) =>
      c.frames
        .filter((f) => f.type === 'session:output')
        .map((f) => String(f.data))
        .join('')
    const client = await Client.open(port)
    expect(await createChat(client, { engine: 'codex' })).toMatchObject({ engine: 'codex' })
    // First frame: without any session:output the console stays on "Connecting to session…".
    await client.next((f) => f.type === 'session:output' && String(f.data).includes('ChatGPT (codex)'))
    expect(consoleText(client)).toContain('model gpt-fake')

    await say(client, 'hello console', 'sub-console')
    await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: hello console'))
    await vi.waitFor(() => expect(consoleText(client)).toContain('turn completed'), { timeout: 5_000 })
    const log = consoleText(client)
    expect(log).toContain('hello console')
    expect(log).toContain('echo: hello console')
    expect(log).not.toMatch(/[^\r]\n/)

    // A second window on the same live chat gets the console back at once.
    const conv = await client.next((f) => f.type === 'session:conversation-id')
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId: conv.conversationId })
    const replay = await again.next((f) => f.type === 'session:output')
    const attached = await again.next((f) => f.type === 'session:created' && f.reattached === true)
    // The client drops terminal bytes until this handshake authenticates the tab.
    expect(again.frames.indexOf(attached)).toBeLessThan(again.frames.indexOf(replay))
    // Byte-exact: the reply streamed mid-line, and the replay must not split it.
    expect(replay.data).toBe(consoleText(client))
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it('tells a reattached client that the turn which ended meanwhile is over', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    await say(client, 'turn while away', 'sub-away')
    await client.entry((e) => e.type === 'assistant' && text(e).startsWith('echo: turn while away'))
    const conv = await client.next((f) => f.type === 'session:conversation-id')
    // The window that saw `working` is gone; the edge back to idle went to it only.
    const again = await Client.open(port)
    again.send({ type: 'session:resume', token: 'tok-a', protocolVersion: 1, conversationId: conv.conversationId })
    const state = await again.next((f) => f.type === 'session:activity')
    expect(state).toMatchObject({ isWorking: false, promptReady: true, hookDriven: true })
    again.send({ type: 'session:end' })
    again.close()
    client.close()
  }, 30_000)

  it('runs Bridge MCP tools through the real handler, per-session Bearer and host round trip', async () => {
    const a = await Client.open(port)
    const b = await Client.open(port)
    await createChat(a, { engine: 'codex' })
    b.send({ type: 'session:create', token: 'tok-b', engine: 'codex', protocolVersion: 1 })
    await b.next((f) => f.type === 'session:created')
    a.mcpReply = () => ({ content: [{ type: 'text', text: 'body of /work/project/a.txt' }] })
    b.mcpReply = () => ({ content: [{ type: 'text', text: 'B only' }] })

    await Promise.all([
      say(a, '/fake-mcp Read {"file_path":"/work/project/a.txt"}', 'mcp-a'),
      say(b, '/fake-mcp Read {"file_path":"/b.txt"}', 'mcp-b'),
    ])
    const result = await a.entry(
      (e) => e.type === 'user' && Array.isArray(e.message?.content) && e.message.content[0]?.type === 'tool_result',
    )
    expect(JSON.stringify(result)).toContain('body of /work/project/a.txt')
    const call = await a.entry((e) => e.type === 'assistant' && e.message?.content?.[0]?.type === 'tool_use')
    expect(call.message.content[0]).toMatchObject({
      name: 'mcp__bridge__Read',
      input: { file_path: '/work/project/a.txt' },
    })
    await b.entry((e) => JSON.stringify(e).includes('B only'))

    // Each chat's tool call reached only its own client.
    expect(a.mcpCalls.map((f) => f.input)).toEqual([{ file_path: '/work/project/a.txt' }])
    expect(b.mcpCalls.map((f) => f.input)).toEqual([{ file_path: '/b.txt' }])
    expect(JSON.stringify(a.entries())).not.toContain('B only')
    for (const c of [a, b]) {
      c.send({ type: 'session:end' })
      c.close()
    }
  }, 30_000)
})
