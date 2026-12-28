import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import * as drivers from './engine-drivers'
import { localCommandResponse, replayLocalCommands } from './local-command-responses'
import { submitTextToSession } from './session-io'
import { SessionCliControl } from './session-cli-control'
import type { CliModTransport } from './cli-mod-transport'
import { replaySubmissionReceipts } from './submission-receipts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})
function fixture(engine: PtySession['engine'] = 'claude', read?: () => Promise<string>) {
  const driver = drivers.engineDriver(engine!)
  vi.spyOn(drivers, 'engineDriver').mockReturnValue({
    ...driver,
    informationCommands: { manual: { opensPanel: true, read } },
  })
  const frames: any[] = []
  const session = {
    id: 'local',
    engine,
    state: 'running',
    cwd: '.',
    pty: { write: vi.fn() },
    ws: { readyState: 1, bufferedAmount: 0, send: (s: string) => frames.push(JSON.parse(s)) },
  } as unknown as PtySession
  return { session, frames }
}

describe('driver-declared information commands from chat', () => {
  it.each(['/rewind', ' /rewind ', '/rewind previous-turn', '/rewind\n'])(
    'settles %j honestly before the native navigation binding is ready, without sending it to the model',
    async (text) => {
      const f = fixture('codex')
      vi.restoreAllMocks()
      const submit = vi.fn()
      f.session.agentInput = { submit } as unknown as NonNullable<PtySession['agentInput']>
      submitTextToSession(f.session, text, 'rewind-request')
      await vi.waitFor(() =>
        expect(f.frames.at(-1)).toMatchObject({
          id: 'rewind-request',
          state: 'read',
          committed: true,
          localResponse: 'The session is not ready.',
          navigation: { title: 'Return to a prompt', detail: 'The session is not ready.' },
        }),
      )
      submitTextToSession(f.session, text, 'rewind-request')
      submitTextToSession(f.session, text, 'next-rewind-request')
      await vi.waitFor(() => expect(f.frames.at(-1)).toMatchObject({ id: 'next-rewind-request', committed: true }))
      expect(submit).not.toHaveBeenCalled()
      expect(f.session.pty.write).not.toHaveBeenCalled()
      f.frames.length = 0
      replaySubmissionReceipts(f.session)
      expect(f.frames.filter((frame) => frame.id === 'rewind-request')).toHaveLength(1)
      expect(f.frames.filter((frame) => frame.id === 'next-rewind-request')).toHaveLength(1)
    },
  )
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'routes declared navigation through the same request contract for %s',
    async (engine) => {
      const f = fixture(engine)
      vi.restoreAllMocks()
      const panel = { title: 'Choose a prompt', detail: 'Whole turns only.' }
      const navigation = vi.fn().mockResolvedValue(panel)
      vi.spyOn(drivers, 'engineDriver').mockReturnValue({ ...drivers.engineDriver(engine), navigation })
      submitTextToSession(f.session, '/rewind page:opaque', 'request-one')
      await vi.waitFor(() =>
        expect(f.frames.at(-1)).toMatchObject({ id: 'request-one', committed: true, navigation: panel }),
      )
      submitTextToSession(f.session, '/rewind page:opaque', 'request-one')
      expect(navigation).toHaveBeenCalledExactlyOnceWith(f.session, 'page:opaque', 'request-one')
      expect(f.session.pty.write).not.toHaveBeenCalled()
      f.frames.length = 0
      replaySubmissionReceipts(f.session)
      expect(f.frames.filter((frame) => frame.id === 'request-one')).toHaveLength(1)
      expect(f.frames[0]).toMatchObject({ navigation: panel, snapshot: true })
    },
  )
  it.each(['claude', 'antigravity'] as const)('keeps native %s rewind on its existing navigation path', (engine) => {
    const f = fixture(engine)
    vi.restoreAllMocks()
    expect(localCommandResponse(f.session, '/rewind', 'native-rewind')).toBe(false)
    expect(f.frames).toHaveLength(0)
  })
  it.each(['/vim', '/terminal-setup', '/think-back 2025'])(
    'answers %j in a chat whose engine has no command line instead of sending it to the model',
    (text) => {
      const f = fixture('codex')
      vi.restoreAllMocks()
      const submit = vi.fn()
      f.session.agentInput = { submit } as unknown as NonNullable<PtySession['agentInput']>
      submitTextToSession(f.session, text, 'command-id')
      expect(submit).not.toHaveBeenCalled()
      expect(f.frames.at(-1)).toMatchObject({
        id: 'command-id',
        state: 'read',
        committed: true,
        localResponse: expect.stringContaining('not available in ChatGPT chats'),
      })
    },
  )
  it.each([
    '/compact',
    '/rename Release notes',
    '/clear',
    '/new',
    '/resume',
    '/plan the refactor',
    '/usr/bin is missing on the server',
  ])('still delivers %j that ChatGPT handles or that names no command', (text) => {
    const f = fixture('codex')
    vi.restoreAllMocks()
    const submit = vi.fn()
    f.session.agentInput = { submit } as unknown as NonNullable<PtySession['agentInput']>
    submitTextToSession(f.session, text, 'message-id')
    expect(submit).toHaveBeenCalledOnce()
  })
  it.each(['claude', 'antigravity'] as const)('leaves an undeclared command to the %s command line', (engine) => {
    const f = fixture(engine)
    vi.restoreAllMocks()
    expect(localCommandResponse(f.session, '/goal', 'cli-command')).toBe(false)
  })
  it('publishes each of 33 help cards once when reattaching', () => {
    const f = fixture()
    vi.restoreAllMocks()
    const control = new SessionCliControl(f.session)
    try {
      for (let i = 0; i < 33; i++) localCommandResponse(f.session, '/help', `help-${i}`)
      f.frames.length = 0
      control.replay()
      replaySubmissionReceipts(f.session)
      const cards = f.frames.filter((frame) => frame.localResponseKind === 'session-help')
      expect(cards).toHaveLength(33)
      expect(cards.every((frame) => frame.localResponseEngine === 'claude')).toBe(true)
    } finally {
      control.close()
    }
  })
  it.each(['claude', 'codex', 'antigravity'] as const)(
    'intercepts literal /help in the real %s registry',
    async (engine) => {
      const f = fixture(engine)
      vi.restoreAllMocks()
      expect(localCommandResponse(f.session, '/help', 'literal-help')).toBe(true)
      await vi.waitFor(() =>
        expect(f.frames.at(-1)).toMatchObject({ id: 'literal-help', state: 'read', committed: true }),
      )
      expect(f.session.pty.write).not.toHaveBeenCalled()
    },
  )
  it.each(['idle', 'blocked', 'working'] as const)(
    'refreshes authoritative %s readiness after a local answer',
    (state) => {
      const f = fixture()
      vi.restoreAllMocks()
      const control = new SessionCliControl(f.session)
      try {
        control.nativeStatus(state)
        f.frames.length = 0
        submitTextToSession(f.session, '/help unique-attempt', 'help-ready')
        expect(f.frames.findLast((frame) => frame.id === 'help-ready')).toMatchObject({ state: 'read' })
        expect(f.frames.at(-1)).toMatchObject({
          type: 'session:activity',
          hookDriven: true,
          promptReady: state === 'idle',
        })
        expect(f.session.pty.write).not.toHaveBeenCalled()
      } finally {
        control.close()
      }
    },
  )
  it('retries a failed source for a new ID while retaining the first ID outcome', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('temporary failure')).mockResolvedValue('recovered CLI help')
    const f = fixture('claude', read)
    localCommandResponse(f.session, '/manual', 'first')
    await vi.waitFor(() => expect(f.frames.at(-1).localResponse).toContain('only in the terminal'))
    localCommandResponse(f.session, '/manual', 'second')
    await vi.waitFor(() => expect(f.frames.at(-1).localResponse).toBe('recovered CLI help'))
    localCommandResponse(f.session, '/manual', 'first')
    expect(f.frames.at(-1).localResponse).toContain('only in the terminal')
    expect(read).toHaveBeenCalledTimes(2)
  })
  it.each(['claude', 'codex', 'antigravity'] as const)('uses the same registry contract for %s', async (engine) => {
    const read = vi.fn(async () => 'Actual CLI help')
    const f = fixture(engine, read)
    submitTextToSession(f.session, '/manual', 'help-id')
    await vi.waitFor(() =>
      expect(f.frames.at(-1)).toMatchObject({
        id: 'help-id',
        state: 'read',
        committed: true,
        localResponse: 'Actual CLI help',
      }),
    )
    submitTextToSession(f.session, '/manual changed arguments', 'help-id')
    expect(read).toHaveBeenCalledOnce()
    expect(f.session.pty.write).not.toHaveBeenCalled()
    expect(replayLocalCommands(f.session)).toEqual(['help-id'])
  })
  it.each(['claude', 'codex', 'antigravity'].flatMap((engine) => [3, 33].map((count) => [engine, count] as const)))(
    'never opens a panel for %s / %i commands and reads the following question under its own ID',
    async (engine, count) => {
      const f = fixture(
        engine as PtySession['engine'],
        vi.fn(async () => 'CLI catalog'),
      )
      const mod = {
        holdsWhileBusy: true,
        healthy: () => true,
        whenEmpty: () => {},
        submit: vi.fn(() => true),
        abort: vi.fn(() => true),
      } as unknown as CliModTransport
      const control = new SessionCliControl(f.session, mod)
      try {
        for (let n = 0; n < count; n++) submitTextToSession(f.session, '/manual', `help-${n}`)
        await vi.waitFor(() => expect(f.frames.filter((frame) => frame.localResponse)).toHaveLength(count))
        expect(f.session.pty.write).not.toHaveBeenCalled()
        expect(mod.submit).not.toHaveBeenCalled()
        submitTextToSession(f.session, 'original question', 'question-id')
        expect(mod.submit).toHaveBeenCalledOnce()
        control.transcript([
          {
            type: 'user',
            uuid: 'native-question',
            timestamp: new Date().toISOString(),
            message: { role: 'user', content: 'original question' },
          } as any,
        ])
        expect(f.frames.findLast((frame) => frame.id === 'question-id')).toMatchObject({
          state: 'read',
          uuid: 'native-question',
        })
        expect(f.frames.some((frame) => frame.id === 'question-id' && frame.state === 'uncertain')).toBe(false)
        // A second client cannot turn an existing question ID into a new local command.
        submitTextToSession(f.session, '/manual', 'question-id')
        expect(f.frames.at(-1)).toMatchObject({ id: 'question-id', state: 'read', uuid: 'native-question' })
      } finally {
        control.close()
      }
    },
  )
  it.each([
    undefined,
    async () => '',
    async () => {
      throw new Error('CLI unavailable')
    },
  ])('honestly redirects to the terminal when no source is available', async (read) => {
    const f = fixture('codex', read)
    localCommandResponse(f.session, '/manual', 'id')
    await vi.waitFor(() => expect(f.frames.at(-1).localResponse).toContain('only in the terminal'))
    expect(f.session.pty.write).not.toHaveBeenCalled()
  })
  it('bounds a missing source and ignores its late result after replay to a second client', async () => {
    vi.useFakeTimers()
    let resolve!: (text: string) => void
    const read = vi.fn(
      () =>
        new Promise<string>((done) => {
          resolve = done
        }),
    )
    const f = fixture('claude', read)
    localCommandResponse(f.session, '/manual', 'id')
    await vi.advanceTimersByTimeAsync(6000)
    expect(f.frames.at(-1).localResponse).toContain('only in the terminal')
    const second: any[] = []
    f.session.ws = { readyState: 1, bufferedAmount: 0, send: (s: string) => second.push(JSON.parse(s)) } as any
    localCommandResponse(f.session, 'changed text', 'id')
    expect(second.at(-1).localResponse).toContain('only in the terminal')
    resolve('late help')
    await vi.advanceTimersByTimeAsync(1)
    expect(second).toHaveLength(1)
    expect(read).toHaveBeenCalledOnce()
    expect(localCommandResponse(f.session, 'ordinary question', 'other')).toBe(false)
  })
})
