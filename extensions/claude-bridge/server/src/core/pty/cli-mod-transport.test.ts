import { afterEach, describe, expect, it, vi } from 'vitest'
import http from 'node:http'
import fs from 'node:fs'
import { CLI_MOD_VERSION, CliModTransport, POLL_HOLD_MS } from './cli-mod-transport'
import { createCliModTransport } from './cli-mod-start'
import { resetCliVersionProbes } from './cli-version-probe'
import type { CliHandlerConditions } from '../hooks/cli-handler-conditions'
const transports: CliModTransport[] = []
const versionProbe = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ execFile: versionProbe }))
afterEach(() => {
  transports.splice(0).forEach((t) => t.dispose())
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  versionProbe.mockReset()
  resetCliVersionProbes()
})
async function setup() {
  const transport = new CliModTransport('session-a')
  transports.push(transport)
  await transport.listen()
  const call = (route: string, extra: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      const req = http.request({ socketPath: transport.socketPath, path: route, method: 'POST' }, (res) => {
        let body = ''
        res.on('data', (chunk) => {
          body += chunk
        })
        res.on('end', () => resolve({ status: res.statusCode, ...(body ? JSON.parse(body) : {}) }))
      })
      req.on('error', reject)
      req.end(
        JSON.stringify({
          protocol: 1,
          session: 'session-a',
          instance: 'one',
          version: CLI_MOD_VERSION,
          turnId: null,
          ...extra,
        }),
      )
    })
  return { transport, call }
}
// The transport is Linux-only in production (createCliModTransport); Windows has no AF_UNIX path listen.
const socketIt = it.skipIf(process.platform === 'win32')

describe('private mod transport', () => {
  it('allows an explicit opt-out without probing the CLI', async () => {
    vi.stubEnv('BRIDGE_CLI_MOD', '0')
    expect(await createCliModTransport('unused')).toBeUndefined()
    expect(versionProbe).not.toHaveBeenCalled()
  })
  it.each(['win32', 'darwin', 'freebsd'])('falls back without probing or opening a socket on %s', async (platform) => {
    vi.stubEnv('BRIDGE_CLI_MOD', undefined)
    vi.stubGlobal('process', { ...process, platform })
    expect(await createCliModTransport('unused')).toBeUndefined()
    expect(versionProbe).not.toHaveBeenCalled()
  })
  socketIt('enables the pinned CLI by default, using the session invocation and environment', async () => {
    vi.stubEnv('BRIDGE_CLI_MOD', undefined)
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    versionProbe.mockImplementation((_cmd, _args, _options, callback) =>
      callback(null, `${CLI_MOD_VERSION} (Claude Code)\n`),
    )
    const cli = { command: '/cli/claude', prefix: ['--custom'], env: { PATH: '/cli' } }
    const transport = await createCliModTransport('default', cli)
    expect(transport).toBeDefined()
    transports.push(transport!)
    expect(versionProbe).toHaveBeenCalledWith(
      cli.command,
      ['--custom', '--version'],
      expect.objectContaining({ env: cli.env, timeout: 5000 }),
      expect.any(Function),
    )
  })
  it.each(['2.1.312 (Claude Code)', '2.1.329 (Claude Code)', 'unknown', ''])(
    'falls back cleanly for CLI %j',
    async (version) => {
      vi.stubEnv('BRIDGE_CLI_MOD', undefined)
      vi.stubGlobal('process', { ...process, platform: 'linux' })
      versionProbe.mockImplementation((_cmd, _args, _options, callback) =>
        callback(version ? null : new Error('unavailable'), version),
      )
      expect(await createCliModTransport('unused')).toBeUndefined()
    },
  )
  it('falls back when the version probe throws synchronously', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    versionProbe.mockImplementation(() => {
      throw new Error('invalid invocation')
    })
    expect(await createCliModTransport('unused')).toBeUndefined()
  })
  socketIt('disposes a transport whose socket cannot listen', async () => {
    vi.stubGlobal('process', { ...process, platform: 'linux' })
    versionProbe.mockImplementation((_cmd, _args, _options, callback) =>
      callback(null, `${CLI_MOD_VERSION} (Claude Code)`),
    )
    vi.spyOn(CliModTransport.prototype, 'listen').mockRejectedValue(new Error('socket unavailable'))
    const dispose = vi.spyOn(CliModTransport.prototype, 'dispose')
    expect(await createCliModTransport('unused')).toBeUndefined()
    expect(dispose).toHaveBeenCalledOnce()
  })
  socketIt('requires a session/version handshake and protects socket permissions', async () => {
    const { transport, call } = await setup()
    expect((await call('/poll')).status).toBe(409)
    expect((await call('/hello', { session: 'other' })).status).toBe(409)
    expect((await call('/hello', { version: '2.1.312' })).status).toBe(409)
    expect(transport.healthy()).toBe(false)
    expect((await call('/hello')).status).toBe(200)
    expect(transport.healthy()).toBe(true)
    expect(fs.statSync(transport.directory).mode & 0o777).toBe(0o700)
    expect(fs.statSync(transport.socketPath).mode & 0o777).toBe(0o600)
  })
  socketIt('claims once, keeps heartbeat alive for queued prompts, and forwards boundaries in order', async () => {
    const { transport, call } = await setup()
    const turns: Array<string | null> = []
    transport.onTurn = (turn) => turns.push(turn)
    await call('/hello')
    expect(transport.submit('Привет\n世界', vi.fn())).toBe(true)
    const claimed = await call('/poll')
    expect(claimed.commands).toEqual([{ kind: 'submit', id: 1, text: 'Привет\n世界' }])
    expect((await call('/poll')).commands).toEqual([])
    await call('/poll', { turns: [{ turnId: 'a' }, { turnId: null }] })
    expect(turns.slice(-3)).toEqual(['a', null, null])
    expect(transport.abort('a', vi.fn())).toBe(true)
    expect((await call('/poll')).commands).toEqual([{ kind: 'abort', id: 2, turnId: 'a' }])
  })
  socketIt('retains commands on lease expiry and retires them only on instance replacement', async () => {
    const { transport, call } = await setup()
    const fallback = vi.fn(),
      uncertain = vi.fn()
    transport.onUncertain = uncertain
    await call('/hello')
    transport.submit('claimed', fallback)
    await call('/poll')
    transport.submit('not claimed', fallback)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 4000)
    expect(transport.healthy()).toBe(false)
    expect(fallback).not.toHaveBeenCalled()
    expect(uncertain).not.toHaveBeenCalled()
    expect(transport.submit('next', fallback)).toBe(false)
    expect((await call('/poll')).status).toBe(409)
    await call('/hello', { instance: 'replacement' })
    expect(fallback).toHaveBeenCalledOnce()
    expect(uncertain).toHaveBeenCalledOnce()
  })
  socketIt('bounds queue/text and cleans only its own paths', async () => {
    const { transport, call } = await setup()
    await call('/hello')
    expect(transport.submit('x'.repeat(131_073), vi.fn())).toBe(false)
    for (let n = 0; n < 64; n++) expect(transport.submit('x', vi.fn())).toBe(true)
    expect(transport.submit('full', vi.fn())).toBe(false)
    transport.dispose()
    expect(fs.existsSync(transport.directory)).toBe(false)
  })

  socketIt('resets original-handler decisions once per completed turn and on replacement', async () => {
    const { transport, call } = await setup()
    const reset = vi.fn()
    transport.hookConditions = { reset, dispose: vi.fn() } as unknown as CliHandlerConditions
    await call('/hello')
    await call('/poll', { turnId: 'first' })
    await call('/poll', { turns: [{ turnId: 'first' }, { turnId: null }] })
    await call('/poll')
    expect(reset).toHaveBeenCalledTimes(1)
    await call('/hello', { instance: 'replacement' })
    expect(reset).toHaveBeenCalledTimes(2)
  })

  socketIt('refuses condition requests after the lease expired and serves them again after a new hello', async () => {
    const { transport, call } = await setup()
    const prepare = vi.fn(async () => ({ generation: 'g' }))
    const reset = vi.fn()
    transport.hookConditions = { prepare, reset, dispose: vi.fn() } as unknown as CliHandlerConditions
    await call('/hello')
    expect((await call('/hooks/prepare', { generation: 'g', event: 'PreToolUse', payload: {} })).status).toBe(200)
    // No request for more than three seconds, e.g. a stalled CLI.
    const now = Date.now()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 3001)
    expect(transport.healthy()).toBe(false)
    clock.mockRestore()
    expect(reset).toHaveBeenCalledOnce()
    expect((await call('/hooks/prepare', { generation: 'h', event: 'PreToolUse', payload: {} })).status).toBe(409)
    expect(prepare).toHaveBeenCalledOnce()
    // The same module instance introduces itself again and is served.
    expect((await call('/hello')).status).toBe(200)
    expect((await call('/hooks/prepare', { generation: 'h', event: 'PreToolUse', payload: {} })).status).toBe(200)
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(transport.healthy()).toBe(true)
  })

  socketIt('cancels a disconnected prepare request before it acquires the declaration catalog', async () => {
    const { transport, call } = await setup()
    let started!: () => void
    const ready = new Promise<void>((resolve) => (started = resolve))
    let observed!: AbortSignal
    const prepare = vi.fn((_event, _payload, _generation, signal: AbortSignal) => {
      observed = signal
      started()
      return new Promise<Record<string, never>>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      })
    })
    transport.hookConditions = { prepare, dispose: vi.fn() } as unknown as CliHandlerConditions
    await call('/hello')
    const req = http.request({ socketPath: transport.socketPath, path: '/hooks/prepare', method: 'POST' })
    req.on('error', () => {})
    req.end(
      JSON.stringify({ protocol: 1, session: 'session-a', version: CLI_MOD_VERSION, instance: 'one', generation: 'a' }),
    )
    await ready
    const cancelled = new Promise<void>((resolve) =>
      observed.addEventListener('abort', () => resolve(), { once: true }),
    )
    req.destroy()
    await cancelled
    expect(observed.aborted).toBe(true)
  })
  socketIt('holds an idle poll open and answers it as soon as a command arrives', async () => {
    const { transport, call } = await setup()
    await call('/hello')
    let answered: any
    const held = call('/poll', { wait: true }).then((r) => (answered = r))
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(answered).toBeUndefined()
    // The held request is the heartbeat: the lease stays valid past 3 s of silence.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 10_000)
    expect(transport.healthy()).toBe(true)
    vi.mocked(Date.now).mockRestore()
    expect(transport.submit('hello', vi.fn(), 'sub-1')).toBe(true)
    await held
    expect(answered).toMatchObject({
      status: 200,
      commands: [{ kind: 'submit', text: 'hello', submissionId: 'sub-1' }],
    })
    // A report without `wait` is answered immediately, as before.
    expect(await call('/poll', { acks: [{ id: 1 }] })).toMatchObject({ status: 200, commands: [] })
  })
  socketIt('answers a held poll empty after the hold window and keeps the lease', async () => {
    const { transport, call } = await setup()
    await call('/hello')
    const started = Date.now()
    expect(await call('/poll', { wait: true })).toMatchObject({ status: 200, commands: [] })
    expect(Date.now() - started).toBeGreaterThanOrEqual(POLL_HOLD_MS - 50)
    expect(transport.healthy()).toBe(true)
  })
  socketIt('teardown answers a held poll without handing out a pending command', async () => {
    const { transport, call } = await setup()
    await call('/hello')
    const held = call('/poll', { wait: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const fallback = vi.fn()
    // Queue a command without waking the poll, as a racing teardown would see it.
    ;(transport as any).pending.set(99, { command: { id: 99, kind: 'submit', text: 'x' }, claimed: false, fallback })
    transport.dispose()
    expect(await held).toMatchObject({ status: 200, commands: [] })
  })
})
