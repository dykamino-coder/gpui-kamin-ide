// The Claude CLI falls silent and answers again (or never does): the terminal
// gets nothing, the chat one state while it lasts, the journal every change.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Readable } from 'node:stream'
import type { PtySession } from '../types/pty'
import { createCliModTransport } from './cli-mod-start'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { resetCliVersionProbes } from './cli-version-probe'
import { SessionCliControl } from './session-cli-control'

const journal = vi.hoisted(() => vi.fn())
vi.mock('../logging/lifecycle', async (original) => ({
  ...(await original<typeof import('../logging/lifecycle')>()),
  // The connection's own events: what else the chat journals is not asked here.
  lifecycleLog: (event: string, fields: object) => event.startsWith('cli_mod_') && journal(event, fields),
}))
const versionProbe = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', async (original) => ({
  ...(await original<typeof import('node:child_process')>()),
  execFile: versionProbe,
}))

interface Frame {
  type: string
  id?: string
  state?: string
  warning?: string
  cliLink?: { state: string; silentMs?: number } | null
}

const cleanups: Array<() => void> = []
beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  cleanups.splice(0).forEach((end) => end())
  journal.mockReset()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  resetCliVersionProbes()
})

function chat() {
  const frames: Frame[] = []
  const session = {
    id: 'session-a',
    state: 'running',
    pty: { write: vi.fn(), onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (text: string) => frames.push(JSON.parse(text)) },
  } as unknown as PtySession
  const transport = new CliModTransport('session-a')
  const control = new SessionCliControl(session, transport)
  cleanups.push(() => (control.close(), transport.dispose()))
  const request = (route: string, extra: object = {}) =>
    new Promise<{ commands: Array<{ id: number; kind: string }> }>((resolve) => {
      const body = { protocol: 1, session: 'session-a', instance: 'one', version: CLI_MOD_VERSION, turnId: null }
      const req = Object.assign(Readable.from([Buffer.from(JSON.stringify({ ...body, ...extra }))]), {
        method: 'POST',
        url: route,
      })
      const res = { writableEnded: false, writeHead: () => res, once: () => res, end: (text?: string) => done(text) }
      const done = (text = '{}') => ((res.writableEnded = true), resolve(JSON.parse(text)), res)
      ;(transport as unknown as { server: NodeJS.EventEmitter }).server.emit('request', req, res)
    })
  /** The CLI runs for a while: its mod asks every second. */
  const run = async (seconds: number) => {
    for (let n = 0; n < seconds; n++) {
      vi.advanceTimersByTime(1000)
      await request('/poll')
    }
  }
  /** The CLI process does not run, then goes on: it registers again. */
  const pause = async (seconds: number) => {
    vi.advanceTimersByTime(seconds * 1000)
    await request('/hello')
  }
  return {
    session,
    transport,
    control,
    frames,
    request,
    run,
    pause,
    terminal: () => frames.filter((frame) => frame.type === 'session:output'),
    states: () => frames.filter((frame) => 'cliLink' in frame).map((frame) => frame.cliLink?.state ?? null),
    row: (id: string) => frames.findLast((frame) => frame.type === 'session:submission' && frame.id === id),
  }
}
const events = (name?: string) => journal.mock.calls.map(([event]) => event).filter((event) => !name || event === name)

it('keeps repeated short pauses out of the terminal and the chat, and journals each one', async () => {
  const c = chat()
  await c.request('/hello')
  for (let n = 0; n < 6; n++) {
    await c.run(2)
    await c.pause(5)
  }
  expect(c.terminal()).toEqual([])
  expect(c.states()).toEqual([])
  expect(events()).toEqual(Array.from({ length: 6 }, () => ['cli_mod_lost', 'cli_mod_back']).flat())
  expect(journal.mock.calls[0]![1]).toMatchObject({ sessionId: 'session-a', silentMs: 3001 })
  expect(journal.mock.calls[1]![1]).toMatchObject({ silentMs: 5000 })
})

it('shows a long pause once, repeats it to a chat that attaches, and removes it on return', async () => {
  const c = chat()
  await c.request('/hello')
  await c.run(2)
  vi.advanceTimersByTime(9_900)
  expect(c.states()).toEqual([])
  vi.advanceTimersByTime(20_100)
  expect(c.states()).toEqual(['lost'])
  c.control.replay()
  expect(c.frames.findLast((frame) => frame.cliLink)?.cliLink).toEqual({ state: 'lost', silentMs: 30_000 })
  await c.pause(1)
  expect(c.states()).toEqual(['lost', 'lost', null])
  await c.pause(12)
  expect(c.states()).toEqual(['lost', 'lost', null, 'lost', null])
  expect(c.terminal()).toEqual([])
  expect(events('cli_mod_lost')).toHaveLength(2)
})

it('tells a CLI that never connected from one that stopped answering', async () => {
  const c = chat()
  vi.advanceTimersByTime(14_900)
  expect(c.states()).toEqual([])
  vi.advanceTimersByTime(60_000)
  expect(c.states()).toEqual(['never'])
  await c.request('/hello')
  expect(c.states()).toEqual(['never', null])
  expect(c.terminal()).toEqual([])
  expect(events()).toEqual(['cli_mod_not_connected', 'cli_mod_back'])
})

it('writes nothing about an ordinary start', async () => {
  const c = chat()
  vi.advanceTimersByTime(2000)
  await c.request('/hello')
  await c.run(20)
  expect(c.states()).toEqual([])
  expect(events()).toEqual([])
})

it('takes the state away with the CLI it was about', async () => {
  const c = chat()
  await c.request('/hello')
  vi.advanceTimersByTime(11_000)
  c.control.handoff()
  expect(c.states()).toEqual(['lost', null])
  vi.advanceTimersByTime(60_000)
  expect(c.states()).toEqual(['lost', null])
})

it('delivers a message sent during a short pause once, without a word about it', async () => {
  const c = chat()
  await c.request('/hello')
  await c.run(1)
  vi.advanceTimersByTime(4000)
  expect(c.control.submit('are you there', 'm1')).toBe(true)
  vi.advanceTimersByTime(3000)
  expect(c.row('m1')).toMatchObject({ state: 'queued' })
  expect(c.row('m1')?.warning).toBeUndefined()
  await c.request('/hello')
  const taken = [(await c.request('/poll')).commands, (await c.request('/poll')).commands].flat()
  // The module takes one command once, however often it is told of it.
  const told = new Map(taken.map((command) => [command.id, command]))
  expect([...told.values()]).toMatchObject([{ kind: 'arm', exact: 'are you there' }])
})

it('returns a message to its sender when the pause outlasts the 30 s wait', async () => {
  const c = chat()
  await c.request('/hello')
  await c.run(1)
  vi.advanceTimersByTime(4000)
  c.control.submit('are you there', 'm1')
  vi.advanceTimersByTime(12_000)
  expect(c.row('m1')).toMatchObject({ state: 'queued', warning: expect.stringMatching(/connection to become ready/) })
  vi.advanceTimersByTime(19_000)
  expect(c.row('m1')).toMatchObject({ state: 'cancelled', rejected: true })
  await c.pause(1)
  expect((await c.request('/poll')).commands).toEqual([])
})

it('says on the message, not in the terminal, that its delivery is unconfirmed', async () => {
  const c = chat()
  await c.request('/hello')
  c.control.submit('are you there', 'm1')
  expect((await c.request('/poll')).commands).toHaveLength(1)
  c.transport.onUncertain('m1')
  expect(c.row('m1')).toMatchObject({ state: 'uncertain' })
  expect(c.terminal()).toEqual([])
  expect(events('cli_mod_unconfirmed')).toHaveLength(1)
})

it.each([
  ['2.1.312 (Claude Code)', { modSkip: 'version', cliVersion: '2.1.312' }],
  ['', { modSkip: 'probe' }],
])('journals a mod left out of CLI %j', async (version, facts) => {
  vi.stubEnv('BRIDGE_CLI_MOD', undefined)
  vi.stubGlobal('process', { ...process, platform: 'linux' })
  versionProbe.mockImplementation((_cmd, _args, _options, done) => done(version ? null : new Error('failed'), version))
  expect(await createCliModTransport('session-a')).toBeUndefined()
  expect(journal).toHaveBeenCalledExactlyOnceWith(
    'cli_mod_not_loaded',
    expect.objectContaining({ sessionId: 'session-a', requiredVersion: CLI_MOD_VERSION, ...facts }),
  )
  vi.unstubAllEnvs()
})
