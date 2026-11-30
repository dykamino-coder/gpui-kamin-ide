import { afterEach, describe, expect, it } from 'vitest'
import {
  closeStarted,
  fakeOptions,
  pidFile,
  readPids,
  removeTempDirs,
  startFake,
  survivors,
  textOf,
} from './acp-test-support'
import { AcpAgent } from './client'
import { AcpAuthRequiredError, AcpStartError, AcpTurnTimeoutError, AcpUnsupportedError } from './errors'
import type { AcpEvent } from './events'

afterEach(async () => {
  await closeStarted()
  removeTempDirs()
})

const kinds = (events: AcpEvent[]) => events.map((event) => event.kind)

describe('ACP client handshake', () => {
  it('declares no file or terminal operations and keeps what the agent declared', async () => {
    const { agent } = await startFake()
    expect(agent.capabilities).toEqual({
      loadSession: true,
      image: true,
      audio: false,
      embeddedContext: true,
      mcpHttp: true,
      mcpSse: false,
    })
    expect(agent.agentInfo?.name).toBe('fake-acp-agent')
    expect(agent.authMethods.map((method) => method.id)).toEqual(['fake-login'])
    // The fake echoes what the client declared (and exits on frames without the 2.0 envelope).
    expect((agent.initializeResult as unknown as Record<string, unknown>).seenClientCapabilities).toEqual({
      fs: { readTextFile: false, writeTextFile: false },
      terminal: false,
    })
  })

  it('reports auth_required upward with the offered methods instead of signing in', async () => {
    const { agent } = await startFake({ FAKE_ACP_AUTH: '1' })
    const error = await agent.newSession({ cwd: process.cwd() }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AcpAuthRequiredError)
    expect((error as AcpAuthRequiredError).methods.map((method) => method.id)).toEqual(['fake-login'])
  })
})

describe('ACP client turns', () => {
  it('streams one turn as neutral events in order', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: 'hi' }])).resolves.toBe('end_turn')
    expect(kinds(events)).toEqual([
      'thought',
      'plan',
      'tool.started',
      'tool.updated',
      'usage',
      'unknown',
      'message',
      'turn.ended',
    ])
    expect(events.every((event) => !('replay' in event) || event.replay === false)).toBe(true)
    const started = events.find((event) => event.kind === 'tool.started')
    expect(started).toMatchObject({
      toolCallId: 'call_1',
      toolKind: 'read',
      status: 'pending',
      input: { path: 'notes.txt' },
    })
    expect(events.find((event) => event.kind === 'tool.updated')).toMatchObject({ status: 'completed' })
    expect(events.find((event) => event.kind === 'unknown')).toMatchObject({ update: 'future_kind' })
    expect(events.find((event) => event.kind === 'message')).toMatchObject({ role: 'agent', messageId: 'm1' })
    expect(textOf(events)).toBe('echo: hi')
  })

  it('refuses prompt content and MCP transports the agent did not declare, sending nothing', async () => {
    const sent: string[] = []
    const { agent } = await startFake({}, { onTrace: (dir, msg) => dir === 'out' && sent.push(String(msg.method)) })
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    const before = sent.length
    await expect(
      agent.prompt(sessionId, [{ type: 'audio', data: 'AA==', mimeType: 'audio/wav' }]),
    ).rejects.toBeInstanceOf(AcpUnsupportedError)
    await expect(
      agent.newSession({ cwd: process.cwd(), mcpServers: [{ type: 'sse', name: 's', url: 'http://x', headers: [] }] }),
    ).rejects.toBeInstanceOf(AcpUnsupportedError)
    expect(sent.length).toBe(before)
    await expect(
      agent.prompt(sessionId, [
        { type: 'image', data: 'AA==', mimeType: 'image/png' },
        { type: 'text', text: 'x' },
      ]),
    ).resolves.toBe('end_turn')
  })

  it('cancels a running turn: the agent ends it with stopReason cancelled', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    const turn = agent.prompt(sessionId, [{ type: 'text', text: 'slow' }])
    await expect.poll(() => events.some((event) => event.kind === 'message')).toBe(true)
    await agent.cancel(sessionId)
    await expect(turn).resolves.toBe('cancelled')
    expect(agent.exited).toBeUndefined()

    const controller = new AbortController()
    const second = agent.prompt(sessionId, [{ type: 'text', text: 'slow' }], { signal: controller.signal })
    setTimeout(() => controller.abort(), 60)
    await expect(second).resolves.toBe('cancelled')
  })

  it('refuses permission requests by default and lets a policy allow them', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: 'permission' }])).resolves.toBe('end_turn')
    expect(events.find((event) => event.kind === 'permission.requested')).toMatchObject({ toolCallId: 'call_perm' })
    expect(events.find((event) => event.kind === 'permission.resolved')).toMatchObject({
      outcome: { outcome: 'selected', optionId: 'deny' },
    })
    expect(textOf(events)).toBe('refused')

    const allowing = await startFake(
      {},
      {
        permissionPolicy: async (request) => ({
          outcome: 'selected',
          optionId: request.options.find((option) => option.kind === 'allow_once')!.optionId,
        }),
      },
    )
    const allowedSession = await allowing.agent.newSession({ cwd: process.cwd() })
    await allowing.agent.prompt(allowedSession, [{ type: 'text', text: 'permission' }])
    expect(textOf(allowing.events)).toBe('wrote')
  })

  it('answers a waiting permission request cancelled when the turn is cancelled', async () => {
    const { agent, events } = await startFake({}, { permissionPolicy: () => new Promise(() => {}) })
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    const turn = agent.prompt(sessionId, [{ type: 'text', text: 'permission' }])
    await expect.poll(() => events.some((event) => event.kind === 'permission.requested')).toBe(true)
    await agent.cancel(sessionId)
    await expect(turn).resolves.toBe('cancelled')
    expect(events.find((event) => event.kind === 'permission.resolved')).toMatchObject({
      outcome: { outcome: 'cancelled' },
    })
  })

  it('refuses file operations the agent asks for with method-not-found', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await agent.prompt(sessionId, [{ type: 'text', text: 'fs' }])
    expect(textOf(events)).toBe('fs error -32601')
  })
})

describe('ACP client session load', () => {
  it('marks the history an agent replays during session/load', async () => {
    const { agent, events } = await startFake()
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await agent.prompt(sessionId, [{ type: 'text', text: 'hi' }])
    events.length = 0
    await agent.loadSession({ sessionId, cwd: process.cwd() })
    expect(events.every((event) => event.kind === 'message' && event.replay)).toBe(true)
    expect(textOf(events, 'user')).toBe('hi')
    expect(textOf(events, 'agent')).toBe('echo: hi')
    // The next live turn is not a replay.
    events.length = 0
    await agent.prompt(sessionId, [{ type: 'text', text: 'again' }])
    expect(events.some((event) => 'replay' in event && event.replay)).toBe(false)
  })

  it('refuses session/load honestly when the agent did not declare it', async () => {
    const sent: string[] = []
    const { agent } = await startFake(
      { FAKE_ACP_LOAD: '0' },
      { onTrace: (dir, msg) => dir === 'out' && sent.push(String(msg.method)) },
    )
    expect(agent.capabilities.loadSession).toBe(false)
    await expect(agent.loadSession({ sessionId: 'sess_9', cwd: process.cwd() })).rejects.toBeInstanceOf(
      AcpUnsupportedError,
    )
    expect(sent).not.toContain('session/load')
  })
})

describe('ACP client process ownership', () => {
  it('fails to start on a missing binary, an early exit and a foreign protocol version', async () => {
    await expect(AcpAgent.start({ command: 'no-such-acp-agent-binary', cwd: process.cwd() })).rejects.toBeInstanceOf(
      AcpStartError,
    )
    const early = await AcpAgent.start(fakeOptions({ FAKE_ACP_EXIT_AT_START: '2' })).catch((e: unknown) => e)
    expect(early).toBeInstanceOf(AcpStartError)
    expect((early as AcpStartError).stderrTail).toContain('refusing to start')

    const file = pidFile()
    const foreign = await AcpAgent.start(fakeOptions({ FAKE_ACP_PROTOCOL: '2', FAKE_ACP_PID_FILE: file })).catch(
      (e: unknown) => e,
    )
    expect(foreign).toBeInstanceOf(AcpStartError)
    expect((foreign as Error).message).toContain('ACP version 2')
    expect(await survivors(await readPids(file, 1))).toEqual([])
  })

  it('kills an agent hung in the handshake, grandchildren included', async () => {
    const file = pidFile()
    const started = Date.now()
    const error = await AcpAgent.start(
      fakeOptions(
        { FAKE_ACP_HANG_INIT: '1', FAKE_ACP_PID_FILE: file, FAKE_ACP_GRANDCHILD: '1' },
        { startTimeoutMs: 300 },
      ),
    ).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AcpStartError)
    expect((error as Error).message).toContain('timed out')
    const pids = await readPids(file, 2)
    expect(pids).toHaveLength(2)
    expect(await survivors(pids)).toEqual([])
    expect(Date.now() - started).toBeLessThan(8_000)
  })

  it('kills an agent that hangs in a turn and ignores cancel', async () => {
    const file = pidFile()
    const { agent, events } = await startFake(
      { FAKE_ACP_PID_FILE: file, FAKE_ACP_GRANDCHILD: '1' },
      { cancelGraceMs: 200 },
    )
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    const error = await agent
      .prompt(sessionId, [{ type: 'text', text: 'hang' }], { timeoutMs: 200 })
      .catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AcpTurnTimeoutError)
    expect(agent.exited).toBeDefined()
    expect(events.some((event) => event.kind === 'agent.exited')).toBe(true)
    expect(await survivors(await readPids(file, 2))).toEqual([])
  })

  it('closes and leaves neither the agent nor its child', async () => {
    const file = pidFile()
    const { agent } = await startFake({ FAKE_ACP_PID_FILE: file, FAKE_ACP_GRANDCHILD: '1' })
    const pids = await readPids(file, 2)
    expect(pids).toHaveLength(2)
    const exit = await agent.close()
    // POSIX: the agent quits on EOF, then its group is reaped. Windows: the
    // tree is killed while the agent lives (taskkill /T needs a living root).
    if (process.platform !== 'win32') expect(exit.code).toBe(0)
    expect(await survivors(pids)).toEqual([])
    await expect(agent.newSession({ cwd: process.cwd() })).rejects.toThrow(/closed/)
  })

  // Windows: a child of an agent that quit on its own cannot be found from its
  // dead parent (taskkill /T); owning the tree needs a Job Object (next step).
  it.skipIf(process.platform === 'win32')('reaps the child of an agent that quits on its own', async () => {
    const file = pidFile()
    const { agent } = await startFake({ FAKE_ACP_PID_FILE: file, FAKE_ACP_GRANDCHILD: '1' }, { groupGraceMs: 300 })
    const pids = await readPids(file, 2)
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: 'exit' }])).rejects.toThrow(/closed/)
    await expect.poll(() => agent.exited?.code).toBe(5)
    expect(await survivors(pids)).toEqual([])
  })

  it('closes on a frame over the line limit and stops the agent', async () => {
    const file = pidFile()
    const { agent } = await startFake({ FAKE_ACP_PID_FILE: file }, { maxLineBytes: 1 << 20 })
    const pids = await readPids(file, 1)
    const sessionId = await agent.newSession({ cwd: process.cwd() })
    await expect(agent.prompt(sessionId, [{ type: 'text', text: `bigline ${2 << 20}` }])).rejects.toThrow(
      `line exceeds ${1 << 20} bytes`,
    )
    await expect.poll(() => agent.exited, { timeout: 5_000 }).toBeDefined()
    expect(await survivors(pids)).toEqual([])
  })
})
