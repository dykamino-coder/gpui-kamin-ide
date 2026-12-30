import 'reflect-metadata'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sessions } from '../pty/session-core'
import type { PtySession } from '../types/pty'
import { LOCAL_HOOK_CLIENT_WAIT_MS, cancelSessionLocalExecs, dispatchHook, handleLocalHookResponse } from './dispatcher'
import { clearSession, registerSessionHooks } from './registry'
import { createHooksRoutes } from './routes'

const id = 'hook-client-disconnect'
const app = createHooksRoutes()

function client() {
  return Object.assign(new EventEmitter(), { readyState: 1, send: vi.fn() })
}

function seed(ws: ReturnType<typeof client> | null, source: 'user' | 'bridge' = 'user', timeout?: number) {
  sessions.set(id, { id, ws, mcpToken: 'synthetic', cwd: '/client', state: 'running' } as unknown as PtySession)
  const registered = registerSessionHooks(
    id,
    {
      SessionStart: [{ hooks: [{ type: 'command', command: ':', host: 'local', timeout }] }],
    },
    { kind: source },
  )
  return [...registered.values()][0]!.id
}

function answer(ws: ReturnType<typeof client>) {
  ws.send.mockImplementation((raw: string) => {
    const frame = JSON.parse(raw)
    if (frame.type === 'hook:execute')
      handleLocalHookResponse(ws, frame.requestId, {
        stdout: 'ok',
        stderr: '',
        exitCode: 0,
        outcome: 'success',
        durationMs: 1,
      })
  })
}

async function request(hookId: string, extra: Record<string, unknown> = {}) {
  return app.request(`/api/hooks/${id}/SessionStart/${hookId}`, {
    method: 'POST',
    headers: {
      Authorization: 'Bearer synthetic',
      'X-Bridge-Hook-Relay': 'command',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', ...extra }),
  })
}

afterEach(() => {
  cancelSessionLocalExecs(id)
  clearSession(id)
  sessions.delete(id)
  vi.useRealTimers()
})

describe('local SessionStart relay while the IDE disconnects', () => {
  it.each([null, 2, 3])('reports an absent or closed client once per disconnect (%s)', async (state) => {
    vi.useFakeTimers()
    const ws = state === null ? null : client()
    if (ws) ws.readyState = state!
    const hookId = seed(ws)
    const first = request(hookId)
    let settled = false
    void first.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(LOCAL_HOOK_CLIENT_WAIT_MS - 200)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    const res = await first
    expect(res.status).toBe(200)
    expect((await res.json()).result).toMatchObject({
      exitCode: 1,
      outcome: 'error',
      stderr:
        'Bridge hook dispatch {"event":"SessionStart","type":"command","host":"local"}: Client-host WS is not open — local hooks are skipped until the client reconnects',
    })
    // The same disconnect: no second wait and no second console line.
    const again = await request(hookId)
    expect((await again.json()).result).toMatchObject({ exitCode: 0, stdout: '', stderr: '', outcome: 'cancelled' })
    if (ws) expect(ws.send).not.toHaveBeenCalled()
  })

  it('waits for the client to reattach and runs the hook once on the new socket', async () => {
    vi.useFakeTimers()
    const oldWs = client()
    oldWs.readyState = 3
    const hookId = seed(oldWs)
    const pending = request(hookId)
    await vi.advanceTimersByTimeAsync(1500)
    const ws = client()
    answer(ws)
    sessions.get(id)!.ws = ws as unknown as WebSocket
    await vi.advanceTimersByTimeAsync(200)
    expect((await (await pending).json()).result).toMatchObject({ stdout: 'ok', exitCode: 0 })
    expect(ws.send).toHaveBeenCalledTimes(1)
    expect(oldWs.send).not.toHaveBeenCalled()
  })

  it('reports again after the client came back and dropped a second time', async () => {
    vi.useFakeTimers()
    const hookId = seed(null)
    const first = request(hookId)
    await vi.advanceTimersByTimeAsync(LOCAL_HOOK_CLIENT_WAIT_MS + 200)
    expect((await (await first).json()).result.exitCode).toBe(1)
    const ws = client()
    answer(ws)
    sessions.get(id)!.ws = ws as unknown as WebSocket
    expect((await (await request(hookId)).json()).result).toMatchObject({ stdout: 'ok', exitCode: 0 })
    ws.readyState = 3
    const second = request(hookId)
    await vi.advanceTimersByTimeAsync(LOCAL_HOOK_CLIENT_WAIT_MS + 200)
    expect((await (await second).json()).result).toMatchObject({ exitCode: 1, outcome: 'error' })
  })

  it.each([
    ['/client', '/client'],
    ['', undefined],
  ])('sends the client folder %j as the hook directory %j, never the container one', async (folder, expected) => {
    const ws = client()
    const hookId = seed(ws)
    sessions.get(id)!.cwd = folder
    answer(ws)
    await request(hookId, { cwd: '/home/bridge/.claude/bridge-sessions/token/session' })
    const frame = ws.send.mock.calls
      .map((call) => JSON.parse(call[0] as string))
      .find((sent) => sent.type === 'hook:execute')
    expect(frame.cwd).toBe(expected)
    expect(frame.payload.cwd).toBe(expected)
  })

  it.each(['close', 'error', 'send-error', 'send-throw'])('answers HTTP when WS fails via %s', async (failure) => {
    const ws = client()
    const hookId = seed(ws)
    const sent = new Promise<void>((resolve) => {
      ws.send.mockImplementation((_frame: string, callback?: (err: Error) => void) => {
        if (failure === 'send-throw') {
          resolve()
          throw new Error('closed')
        }
        if (failure === 'send-error') callback?.(new Error('closed'))
        resolve()
      })
    })
    const pending = request(hookId)
    await sent
    if (failure === 'error') ws.emit('error', new Error('closed'))
    else if (failure === 'close') ws.emit('close')
    const res = await pending
    expect(res.status).toBe(200)
    expect((await res.json()).result).toMatchObject({
      exitCode: 1,
      outcome: 'error',
      stderr:
        'Bridge hook dispatch {"event":"SessionStart","type":"command","host":"local"}: Client-host WS disconnected during local hook',
    })
    expect(ws.listenerCount('close')).toBe(0)
    expect(ws.listenerCount('error')).toBe(0)
  })

  it('does not replay the old command on reconnect and permits the next hook', async () => {
    const oldWs = client()
    const hookId = seed(oldWs)
    const sent = new Promise<void>((resolve) => oldWs.send.mockImplementation(() => resolve()))
    const pending = request(hookId)
    await sent
    oldWs.emit('close')
    expect((await (await pending).json()).result.exitCode).toBe(1)
    const ws = client()
    sessions.get(id)!.ws = ws as unknown as WebSocket
    expect(ws.send).not.toHaveBeenCalled()
    ws.send.mockImplementation((raw: string) => {
      const frame = JSON.parse(raw)
      if (frame.type === 'hook:execute')
        handleLocalHookResponse(ws, frame.requestId, {
          stdout: 'ok',
          stderr: '',
          exitCode: 0,
          outcome: 'success',
          durationMs: 1,
        })
    })
    const res = await request(hookId)
    expect((await res.json()).result).toMatchObject({ stdout: 'ok', exitCode: 0 })
    expect(ws.listenerCount('close')).toBe(0)
  })

  it('counts a hook lost in flight as the one report of that disconnect', async () => {
    vi.useFakeTimers()
    const ws = client()
    const hookId = seed(ws)
    const sent = new Promise<void>((resolve) => ws.send.mockImplementation(() => resolve()))
    const lost = request(hookId)
    await sent
    ws.readyState = 3
    ws.emit('close')
    expect((await (await lost).json()).result).toMatchObject({ exitCode: 1, outcome: 'error' })
    // The next hook still waits for the client, then stays quiet.
    const next = request(hookId)
    let settled = false
    void next.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(LOCAL_HOOK_CLIENT_WAIT_MS - 200)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect((await (await next).json()).result).toMatchObject({ exitCode: 0, stderr: '', outcome: 'cancelled' })
    const frames = ws.send.mock.calls.map((call) => JSON.parse(call[0] as string).type)
    expect(frames.filter((type) => type === 'hook:execute')).toHaveLength(1)
  })

  it('returns a missing receipt as an HTTP envelope', async () => {
    vi.useFakeTimers()
    const ws = client()
    const hookId = seed(ws, 'user', 1)
    const sent = new Promise<void>((resolve) => ws.send.mockImplementation(() => resolve()))
    const pending = request(hookId)
    await sent
    await vi.advanceTimersByTimeAsync(2500)
    const res = await pending
    expect(res.status).toBe(200)
    expect((await res.json()).result).toMatchObject({ exitCode: 124, outcome: 'timeout', receipt: 'unacknowledged' })
    expect(ws.listenerCount('close')).toBe(0)
  })

  it('acknowledges the Bridge status hook without dispatch even on a closed WS', async () => {
    const ws = client()
    ws.readyState = 3
    const res = await request(seed(ws, 'bridge'))
    expect(res.status).toBe(200)
    expect((await res.json()).result).toMatchObject({ exitCode: 0, outcome: 'success' })
    expect(ws.send).not.toHaveBeenCalled()
  })
})

describe('a local hook that comes before its client host', () => {
  it.each([
    ['resume', 'a session attached after its CLI started'],
    ['startup', 'a session whose client reconnects after a server replacement'],
  ])('SessionStart(%s) of %s waits for the client and runs once, not reported as failed', async (source) => {
    vi.useFakeTimers()
    const hookId = seed(null)
    const pending = request(hookId, { source })
    let settled = false
    void pending.then(() => (settled = true))
    // Longer than a client's reconnect backoff after a server restart.
    await vi.advanceTimersByTimeAsync(20_000)
    expect(settled).toBe(false)
    const ws = client()
    answer(ws)
    sessions.get(id)!.ws = ws as unknown as WebSocket
    await vi.advanceTimersByTimeAsync(200)
    expect((await (await pending).json()).result).toMatchObject({ stdout: 'ok', exitCode: 0, outcome: 'success' })
    expect(ws.send).toHaveBeenCalledTimes(1)
  })

  it('the Codex and Antigravity hook paths (a direct dispatch with the session reader) wait the same way', async () => {
    vi.useFakeTimers()
    const hookId = seed(null)
    const session = sessions.get(id)!
    const pending = dispatchHook(
      id,
      hookId,
      { hook_event_name: 'SessionStart', source: 'resume' } as never,
      () => session.ws ?? null,
    )
    await vi.advanceTimersByTimeAsync(20_000)
    const ws = client()
    answer(ws)
    session.ws = ws as unknown as WebSocket
    await vi.advanceTimersByTimeAsync(200)
    expect(await pending).toMatchObject({ stdout: 'ok', exitCode: 0, outcome: 'success' })
  })

  it("waits no longer than the hook's own timeout", async () => {
    vi.useFakeTimers()
    const hookId = seed(null, 'user', 3)
    const pending = request(hookId)
    let settled = false
    void pending.then(() => (settled = true))
    await vi.advanceTimersByTimeAsync(2_800)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(400)
    expect((await (await pending).json()).result).toMatchObject({ exitCode: 1, outcome: 'error' })
  })
})
