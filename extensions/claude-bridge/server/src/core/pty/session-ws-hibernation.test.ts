import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { h, Socket, makeSession, sent, socket, asleepChat } from './session-ws-hibernation.test-support'
import { sleepAction } from './session-ws-policy'
import { getSessionWs } from './session-ws-sockets'
import { sendToClient } from './session-io'
import { observeClaudePermission } from './claude-permissions'
import * as dbLifecycle from '../stats/database/lifecycle'
import { SessionCliControl } from './session-cli-control'
import { setSessionPromptReady } from './session-input-coordinator'
import { INPUT_BUDGET } from './session-input-budget'

describe('idle hibernation on the session socket', () => {
  // Codex declares no chat-side mode change; Antigravity declares launch modes,
  // but this session never received them.
  it.each(['codex', 'antigravity'] as const)(
    'answers a %s chat without a declared mode change as unavailable, never by Claude rules',
    async (engine) => {
      const session = makeSession('s-engine', socket, { engine })
      h.sessions.set(session.id, session)
      h.create.mockResolvedValueOnce(session)
      await socket.message({ type: 'session:create', token: 'synthetic' })
      vi.mocked(sendToClient).mockClear()
      await socket.message({ type: 'session:change-claude-permission-mode', sessionId: session.id, mode: 'plan' })
      expect(h.hibernate).not.toHaveBeenCalled()
      expect(vi.mocked(sendToClient).mock.calls.map(([, m]) => m)).toEqual([
        {
          type: 'session:claude-permissions',
          sessionId: session.id,
          available: [],
          reason: 'This engine has no permission modes to change from the chat.',
        },
      ])
    },
  )

  it('changes mode on the bound idle transcript exactly once and resumes without terminal input', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mode-ws-'))
    const store = vi.spyOn(dbLifecycle, 'getDataDir').mockReturnValue(dir)
    try {
      const file = path.join(dir, 'conv-1.jsonl')
      fs.writeFileSync(file, JSON.stringify({ type: 'assistant', message: { stop_reason: 'end_turn' } }) + '\n')
      const original = makeSession('s-mode', socket, { jsonlWatcher: { getFilePath: () => file } })
      h.sessions.set(original.id, original)
      h.create.mockResolvedValueOnce(original)
      await socket.message({ type: 'session:create', token: 'synthetic' })
      const ctl = new SessionCliControl(original as any)
      const mode = (requested: string, id = original.id) =>
        socket.message({ type: 'session:change-claude-permission-mode', sessionId: id, mode: requested })
      observeClaudePermission(original as any, {
        session_id: 'conv-1',
        hook_event_name: 'Stop',
        permission_mode: 'default',
      })
      ctl.parser.feed('\x1b]7501;state=blocked:app=claude-code\x07')
      await mode('plan')
      ctl.parser.feed('\x1b]7501;state=idle:app=claude-code\x07')
      await mode('plan', 'other')
      await mode('unknown-mode')
      expect(h.hibernate).not.toHaveBeenCalled()
      const fresh = makeSession('s-resumed', socket)
      h.create.mockImplementationOnce(async (...args) => {
        fresh.launchConfig = args[3]
        h.sessions.set(fresh.id, fresh)
        return fresh
      })
      const first = mode('plan')
      const second = mode('acceptEdits')
      await Promise.all([first, second])
      expect(h.hibernate).toHaveBeenCalledTimes(1)
      expect(h.create.mock.calls[1]![3]).toMatchObject({
        claudePermissionMode: 'plan',
        resumeConversationId: 'conv-1',
        reuseSettingsDir: original.settingsDir,
      })
      expect(sent(socket)).toContainEqual(expect.objectContaining({ type: 'session:restarted', sessionId: fresh.id }))
      expect(vi.mocked(sendToClient).mock.calls.map(([, m]) => m)).toContainEqual(
        expect.objectContaining({
          type: 'session:claude-permissions',
          sessionId: fresh.id,
          requested: 'plan',
          selected: undefined,
        }),
      )
      expect(h.write).not.toHaveBeenCalled()
    } finally {
      store.mockRestore()
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
  it('stops the CLI without telling the client the session ended', async () => {
    const { handle } = await asleepChat()
    expect(h.hibernate).toHaveBeenCalledWith('s-old')
    expect(handle.awakeSessionId()).toBeNull()
    expect(getSessionWs('s-old')).toBeUndefined()
    expect(vi.mocked(sendToClient).mock.calls.some(([, m]) => (m as any).type === 'session:exit')).toBe(false)
    // No per-second command polling for a sleeping chat.
    socket.send.mockClear()
    vi.mocked(sendToClient).mockClear()
    await vi.advanceTimersByTimeAsync(3000)
    expect(vi.mocked(sendToClient).mock.calls.some(([, m]) => (m as any).type === 'commands:request')).toBe(false)
  })

  it('keeps resize and tool registrations for the wake without waking', async () => {
    await asleepChat()
    await socket.message({ type: 'session:resize', cols: 140, rows: 50 })
    const tools = [{ name: 'new_tool', description: '', inputSchema: {} }]
    await socket.message({ type: 'mcp:register-external-tools', tools })
    await socket.message({ type: 'session:interrupt' })
    expect(h.create).toHaveBeenCalledTimes(1)

    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(async () => {
      h.sessions.set(fresh.id, fresh)
      return fresh
    })
    const submissionContext = {
      original: { text: 'continue', attachments: [{ path: '/work/input.txt', name: 'input.txt', ext: 'txt' }] },
    }
    await socket.message({ type: 'session:submitText', data: 'continue', submissionId: 'sub-1', submissionContext })
    const [, user, tokenId, config] = h.create.mock.calls[1]!
    expect([user, tokenId]).toEqual(['tester', 'token'])
    expect(config).toMatchObject({
      cwd: '/work',
      basePrompt: 'standing instructions',
      transcriptMirrorDir: '/mirror',
      cols: 140,
      rows: 50,
      effort: 'max',
      model: 'opus-test',
      protocolVersion: 2,
      resumeConversationId: 'conv-1',
      reuseSettingsDir: '/sessions/fixture',
    })
    expect(config.carryRegistrations.registeredTools).toEqual(tools)
    expect(sent(socket)).toContainEqual(
      expect.objectContaining({ type: 'session:restarted', sessionId: 's-new', effort: 'max', model: 'opus-test' }),
    )
    expect(h.submit).toHaveBeenCalledWith('s-new', 'continue', 'sub-1', submissionContext)
    expect(getSessionWs('s-new')).toBe(socket)
    expect(h.handles.at(-1).awakeSessionId()).toBe('s-new')
  })

  // A woken chat used to replay its whole transcript, stamped with the new
  // session before session:restarted named it: the client dropped part of it
  // and could keep a 'loading' state with no completion (NOT-LOADED).
  it.each([
    [
      'a paged client continues from what it shows',
      { head: 'file-head', pos: 4096 },
      { mode: 'paged', cursor: { head: 'file-head', pos: 4096 }, continued: true },
    ],
    ['a client without paged history gets it as before', null, undefined],
  ] as const)('wakes with the history of the stopped watcher: %s', async (_name, end, history) => {
    await asleepChat({ jsonlWatcher: { replayAll: vi.fn(), historyEnd: () => end } })
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(async () => {
      h.sessions.set(fresh.id, fresh)
      return fresh
    })
    await socket.message({ type: 'session:submitText', data: 'continue', submissionId: 'sub-1' })
    expect(h.create.mock.calls[1]![3].history).toEqual(history)
    // Only a client whose history goes on may keep what it shows.
    const restarted = sent(socket).find((frame) => frame.type === 'session:restarted')
    expect(restarted.historyKept).toBe(end ? true : undefined)
  })

  it('wakes once for messages that arrive while the CLI starts, in order', async () => {
    await asleepChat()
    let started!: () => void
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = () => {
            h.sessions.set(fresh.id, fresh)
            resolve(fresh)
          }
        }),
    )
    const first = socket.message({ type: 'session:submitText', data: 'one', submissionId: 'a' })
    await vi.advanceTimersByTimeAsync(0)
    const second = socket.message({ type: 'session:submitText', data: 'two', submissionId: 'b' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.submit).not.toHaveBeenCalled()
    started()
    await Promise.all([first, second])
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.submit.mock.calls).toEqual([
      ['s-new', 'one', 'a', undefined],
      ['s-new', 'two', 'b', undefined],
    ])
  })

  it('refuses a message beyond the input budget while the chat wakes, and never delivers it', async () => {
    await asleepChat()
    let started!: () => void
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = () => {
            h.sessions.set(fresh.id, fresh)
            resolve(fresh)
          }
        }),
    )
    const frames = () => vi.mocked(sendToClient).mock.calls.map(([, m]) => m as any)
    const waiting: Array<Promise<unknown>> = []
    for (let i = 0; i < INPUT_BUDGET.messages; i++) {
      waiting.push(socket.message({ type: 'session:submitText', data: `m${i}`, submissionId: `w-${i}` }))
      await vi.advanceTimersByTimeAsync(0)
    }
    await socket.message({ type: 'session:submitText', data: 'one too many', submissionId: 'over' })
    expect(frames()).toContainEqual(
      expect.objectContaining({ type: 'session:submission', id: 'over', state: 'cancelled', rejected: true }),
    )
    expect(frames()).not.toContainEqual(expect.objectContaining({ id: 'over', state: 'queued' }))
    started()
    await Promise.all(waiting)
    expect(h.submit).toHaveBeenCalledTimes(INPUT_BUDGET.messages)
    expect(h.submit.mock.calls.some(([, text]) => text === 'one too many')).toBe(false)
  })

  it('confirms a message at once and reports asleep, waking and awake', async () => {
    await asleepChat()
    const frames = () => vi.mocked(sendToClient).mock.calls.map(([, m]) => m as any)
    expect(frames()).toContainEqual(
      expect.objectContaining({
        type: 'session:activity',
        sessionId: 's-old',
        hibernation: 'asleep',
        promptReady: true,
      }),
    )
    let started!: () => void
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          started = () => {
            h.sessions.set(fresh.id, fresh)
            resolve(fresh)
          }
        }),
    )
    const pending = socket.message({ type: 'session:submitText', data: 'hello', submissionId: 'q-1' })
    await vi.advanceTimersByTimeAsync(0)
    // Before the CLI exists: the receipt and the waking status.
    expect(frames()).toContainEqual(
      expect.objectContaining({ type: 'session:submission', id: 'q-1', text: 'hello', state: 'queued' }),
    )
    expect(frames()).toContainEqual(
      expect.objectContaining({ type: 'session:activity', hibernation: 'waking', isWorking: true }),
    )
    expect(h.acquire).toHaveBeenLastCalledWith({ urgent: true })
    started()
    await pending
    expect(frames()).toContainEqual(
      expect.objectContaining({ type: 'session:activity', sessionId: 's-new', hibernation: 'awake', isWorking: false }),
    )
    expect(h.submit).toHaveBeenCalledWith('s-new', 'hello', 'q-1', undefined)
  })

  it('warms a sleeping chat without a message and promotes it when one arrives', async () => {
    await asleepChat()
    let granted!: () => void
    h.acquire.mockImplementationOnce(() => new Promise((resolve) => (granted = () => resolve(() => {}))))
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(async () => {
      h.sessions.set(fresh.id, fresh)
      return fresh
    })
    await socket.message({ type: 'session:warm' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.acquire).toHaveBeenLastCalledWith({ urgent: false })
    // A second warm-up while one runs starts nothing new.
    await socket.message({ type: 'session:warm' })
    expect(h.acquire).toHaveBeenCalledTimes(1)
    const pending = socket.message({ type: 'session:submitText', data: 'now', submissionId: 'w-1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.promote).toHaveBeenCalledWith({ urgent: false })
    granted()
    await pending
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.submit).toHaveBeenCalledWith('s-new', 'now', 'w-1', undefined)
  })

  it('wakes for a transcript request behind user messages, and a later message does not promote it twice', async () => {
    await asleepChat()
    let granted!: () => void
    h.acquire.mockImplementationOnce(() => new Promise((resolve) => (granted = () => resolve(() => {}))))
    const fresh = makeSession('s-new', socket, { jsonlWatcher: { replayAll: vi.fn(), getFilePath: () => null } })
    h.create.mockImplementationOnce(async () => {
      h.sessions.set(fresh.id, fresh)
      return fresh
    })
    const sync = socket.message({ type: 'jsonl:sync-request', knownUuids: [] })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.acquire).toHaveBeenLastCalledWith({ urgent: false })
    // Another non-user frame while it boots does not jump the queue.
    const other = socket.message({ type: 'mcp:cancel-hook' as never })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.promote).not.toHaveBeenCalled()
    const typed = socket.message({ type: 'session:submitText', data: 'go', submissionId: 'u-1' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.promote).toHaveBeenCalledTimes(1)
    granted()
    await Promise.all([sync, other, typed])
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.submit).toHaveBeenCalledWith('s-new', 'go', 'u-1', undefined)
  })

  it('reads pages and downloads from the file of a sleeping chat', async () => {
    await asleepChat()
    await socket.message({ type: 'jsonl:segment-request', fromTs: '', toTs: '', paged: true })
    await socket.message({ type: 'jsonl:download-request', transferId: 't-1' })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(sent(socket).filter((f) => f.type === 'jsonl:segment-response')).toHaveLength(1)
    expect(sent(socket).filter((f) => f.type === 'jsonl:download-response')).toHaveLength(1)
  })

  it('does not wake for focus reports of the client terminal', async () => {
    await asleepChat()
    await socket.message({ type: 'session:input', data: '\x1b[O' })
    await socket.message({ type: 'session:input', data: '\x1b[I' })
    expect(h.create).toHaveBeenCalledTimes(1)
    const fresh = makeSession('s-new', socket)
    h.create.mockImplementationOnce(async () => {
      h.sessions.set(fresh.id, fresh)
      return fresh
    })
    await socket.message({ type: 'session:input', data: 'y' })
    expect(h.create).toHaveBeenCalledTimes(2)
    expect(h.acquire).toHaveBeenLastCalledWith({ urgent: true })
  })

  it('ignores a warm-up for a chat that is awake', async () => {
    const session = makeSession('s-awake', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    await socket.message({ type: 'session:warm' })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.acquire).not.toHaveBeenCalled()
  })

  it('holds the waking message until the new CLI takes input', async () => {
    await asleepChat()
    const fresh = makeSession('s-new', socket, { state: 'running' })
    new SessionCliControl(fresh as any)
    h.create.mockResolvedValueOnce(fresh)
    const pending = socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
    await vi.advanceTimersByTimeAsync(500)
    expect(h.submit).not.toHaveBeenCalled()
    setSessionPromptReady(fresh as any, true)
    await vi.advanceTimersByTimeAsync(50)
    await pending
    expect(h.submit).toHaveBeenCalledWith('s-new', 'x', 'x', undefined)
  })
  it('waits for the stopped CLI to finish before resuming its transcript', async () => {
    let finished!: () => void
    h.hibernate.mockReset().mockReturnValue(new Promise<void>((resolve) => (finished = resolve)))
    await asleepChat()
    const fresh = makeSession('s-new', socket)
    h.create.mockResolvedValueOnce(fresh)
    const pending = socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
    await vi.advanceTimersByTimeAsync(0)
    expect(h.create).toHaveBeenCalledTimes(1)
    finished()
    await pending
    expect(h.create).toHaveBeenCalledTimes(2)
  })

  it.each(['claude', 'codex', 'antigravity'])(
    'wakes onto the existing %s owner with its history cursor',
    async (engine) => {
      const cursor = { head: 'head', pos: 4096 }
      await asleepChat({ engine, jsonlWatcher: { historyEnd: () => cursor } })
      const live = makeSession('elsewhere', new Socket(), { engine })
      h.sessions.set(live.id, live)
      h.find.mockImplementation((_token, id) => (id === 'conv-1' ? live : undefined))
      await socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
      expect(h.create).toHaveBeenCalledTimes(1)
      expect(live.ws).toBe(socket)
      expect(getSessionWs(live.id)).toBe(socket)
      expect(live.jsonlWatcher.replayAll).toHaveBeenCalledWith({ mode: 'paged', cursor, continued: true })
      expect(sent(socket)).toContainEqual(
        expect.objectContaining({ type: 'session:restarted', sessionId: live.id, historyKept: true }),
      )
      expect(h.submit).toHaveBeenCalledWith(live.id, 'x', 'x', undefined)
    },
  )

  it.each(['claude', 'codex', 'antigravity'])('keeps the %s owner when a waiting wake closes', async (engine) => {
    await asleepChat({ engine })
    const ownerSocket = new Socket()
    const live = makeSession('elsewhere', ownerSocket, { engine, state: 'running' })
    new SessionCliControl(live as any)
    h.sessions.set(live.id, live)
    h.find.mockReturnValue(live)
    await socket.message({ type: 'session:warm' })
    await vi.advanceTimersByTimeAsync(0)
    socket.close()
    setSessionPromptReady(live as any, true)
    await vi.advanceTimersByTimeAsync(50)
    expect(h.destroy).not.toHaveBeenCalled()
    expect(h.sessions.get(live.id)).toBe(live)
    expect(live.ws).toBe(ownerSocket)
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('reports a failed wake as an exited session so the client resumes it', async () => {
    await asleepChat()
    h.create.mockRejectedValueOnce(new Error('spawn failed'))
    await socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
    expect(sendToClient).toHaveBeenCalledWith(socket, { type: 'session:exit', code: -1, sessionId: 's-old' })
    expect(h.submit).not.toHaveBeenCalled()
  })

  it('starts an empty chat fresh with the same cwd and model', async () => {
    await asleepChat({ cliConversationId: null })
    h.create.mockResolvedValueOnce(makeSession('s-new', socket))
    await socket.message({ type: 'session:input', data: 'h' })
    const config = h.create.mock.calls[1]![3]
    expect(config.resumeConversationId).toBeUndefined()
    expect(config.reuseSettingsDir).toBeUndefined()
    expect(config).toMatchObject({ cwd: '/work', model: 'opus-test' })
  })

  it('ends a sleeping chat without spawning or destroying anything', async () => {
    await asleepChat()
    await socket.message({ type: 'session:end' })
    expect(h.create).toHaveBeenCalledTimes(1)
    expect(h.destroy).not.toHaveBeenCalled()
    await socket.message({ type: 'session:submitText', data: 'x', submissionId: 'x' })
    expect(h.create).toHaveBeenCalledTimes(1)
  })

  it('refuses to hibernate a socket that is starting a session', async () => {
    let resolve!: (s: unknown) => void
    h.create.mockReturnValueOnce(new Promise((r) => (resolve = r)))
    const pending = socket.message({ type: 'session:create', token: 'synthetic' })
    await vi.advanceTimersByTimeAsync(0)
    const handle = h.handles.at(-1)
    expect(handle.awakeSessionId()).toBeNull()
    expect(handle.hibernate()).toBe(false)
    resolve(makeSession('s1', socket))
    await pending
  })
})

describe('command report activity', () => {
  it('does not poll an idle chat for its command report', async () => {
    const session = makeSession('s1', socket)
    h.sessions.set(session.id, session)
    h.create.mockResolvedValueOnce(session)
    await socket.message({ type: 'session:create', token: 'synthetic' })
    vi.mocked(sendToClient).mockClear()
    await vi.advanceTimersByTimeAsync(25_000)
    const requests = vi.mocked(sendToClient).mock.calls.filter(([, m]) => (m as any).type === 'commands:request')
    expect(requests).toHaveLength(0)
  })
})

describe('sleepAction', () => {
  it('wakes only for messages that need the CLI', () => {
    for (const type of [
      'session:input',
      'session:submitText',
      'session:change-model',
      'session:change-effort',
      'jsonl:sync-request',
    ])
      expect(sleepAction(type)).toBe('wake')
    for (const type of [
      'session:resize',
      'session:conversation-id-ack',
      'mcp:executor-ready',
      'mcp:receipt',
      'elicitation:response',
      'mcp:register-external-tools',
    ])
      expect(sleepAction(type)).toBe('ignore')
    for (const type of [
      'hook:response',
      'mcp:response',
      'session:switch-engine',
      'commands:list',
      'commands:report',
      'codex:models',
      'engine:models',
    ])
      expect(sleepAction(type)).toBe('pass')
    for (const type of ['session:end', 'session:create', 'session:resume']) expect(sleepAction(type)).toBe('release')
  })
})
