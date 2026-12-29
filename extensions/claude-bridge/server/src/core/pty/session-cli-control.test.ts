import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'
import { requestMaintenanceSubmission, setSessionPromptReady } from './session-input-coordinator'
import { submitTextToSession, writeInputToSession } from './session-io'
import { applyDeterministicStatus } from '../hooks/bridge-status-hooks'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { antigravityInputGrammar } from './antigravity-permission-mode'

// The Antigravity footer names its model; the panel case reads a known one.
vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<typeof import('./antigravity-catalog')>()),
  lastAntigravityModels: () => [{ id: 'model-low', name: 'model (Low)' }],
}))
import { engineDrivers } from './engine-drivers'
import { replaySubmissionReceipts } from './submission-receipts'
import startup from './__fixtures__/claude-w19-startup.json'
import {
  cancelTerminalCommand,
  refuseTerminalCommand,
  settleTerminalCommand,
  trackTerminalCommand,
} from './terminal-command-receipts'

function fixture() {
  const frames: any[] = []
  const write = vi.fn()
  const session = {
    id: 'control',
    state: 'running',
    pty: { write, onData: vi.fn(() => ({ dispose() {} })) },
    ws: { readyState: 1, bufferedAmount: 0, send: (s: string) => frames.push(JSON.parse(s)) },
  } as unknown as PtySession
  const mod = {
    holdsWhileBusy: true,
    healthy: () => true,
    whenEmpty: () => {},
    submit: vi.fn(() => true),
    withdrawSubmission: vi.fn(() => true),
    abort: vi.fn(() => true),
    onTurn: (_: string | null) => {},
    onUnavailable: () => {},
    onUncertain: () => {},
  } as unknown as CliModTransport
  return { frames, write, session, mod, control: new SessionCliControl(session, mod) }
}
const storedPrompt = (content: string, uuid: string) =>
  ({ type: 'user', uuid, timestamp: new Date().toISOString(), message: { role: 'user', content } }) as any

describe('interactive CLI control', () => {
  it('does not interrupt an idle Antigravity startup panel as a model turn', async () => {
    const { clearSessionInputState, prepareAtFirstPrompt, setSessionPromptReady } =
      await import('./session-input-coordinator')
    const { session, control } = fixture()
    const switchTurn = engineDrivers().find((driver) => driver.id === 'antigravity')!.switchTurn!
    try {
      control.nativeStatus('idle')
      setSessionPromptReady(session, false)
      expect(switchTurn.working(session)).toBe(true)
      prepareAtFirstPrompt(
        session,
        ({ ended }) =>
          new Promise((resolve) => {
            ended.addEventListener('abort', () => resolve('drop'), { once: true })
          }),
      )
      setSessionPromptReady(session, true)
      setSessionPromptReady(session, false)
      expect(switchTurn.working(session)).toBe(false)
      for (const status of ['working', 'blocked', 'error'] as const) {
        control.nativeStatus(status)
        setSessionPromptReady(session, false)
        expect(switchTurn.working(session)).toBe(true)
      }
      control.nativeStatus('idle')
      control.rawInput('draft')
      setSessionPromptReady(session, false)
      expect(switchTurn.working(session)).toBe(true)
    } finally {
      clearSessionInputState(session)
      control.close()
    }
  })

  it('delivers chat input through the recorded fullscreen W19 Claude composer', async () => {
    const f = fixture()
    f.control.close()
    const screen = new TerminalInputScreen(claudeInputGrammar)
    screen.resize(104, 30)
    const control = new SessionCliControl(f.session, f.mod, undefined, { inputScreen: screen })
    try {
      screen.output('\x1b[?1049h')
      for (const chunk of startup) screen.output(chunk)
      await new Promise<void>((resolve) => screen.flush(resolve))
      f.mod.onTurn(null)
      control.submit('W19 ordinary chat message', 'w19-chat')
      expect(f.mod.submit).toHaveBeenCalledOnce()
      control.transcript([storedPrompt('W19 ordinary chat message', 'w19-native-row')])
      expect(f.frames.findLast((frame) => frame.id === 'w19-chat')).toMatchObject({
        state: 'read',
        uuid: 'w19-native-row',
      })
      expect(f.frames.filter((frame) => frame.id === 'w19-chat' && frame.state === 'read')).toHaveLength(1)
    } finally {
      control.close()
      screen.dispose()
    }
  })
  it.each(['queued', 'read', 'committed', 'refused', 'cancelled'] as const)(
    'replays one authoritative %s receipt per request on every reconnect',
    (outcome) => {
      const f = fixture()
      const id = `reconnect-${outcome}`
      try {
        if (outcome === 'queued') {
          f.mod.onInputState?.('dialog')
          f.control.submit('question', id)
        } else if (outcome === 'read') {
          f.mod.onTurn(null)
          f.control.submit('question', id)
          f.control.transcript([storedPrompt('question', 'native-row')])
        } else {
          trackTerminalCommand(f.session, id, '/compact', Date.now())
          if (outcome === 'committed') settleTerminalCommand(f.session, 'compact', 'native-conversation')
          else if (outcome === 'refused') refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet', id)
          else cancelTerminalCommand(f.session, 'compact', id)
        }
        const receipt = f.frames.findLast((frame) => frame.id === id)
        expect(receipt).toBeDefined()
        for (let reconnect = 0; reconnect < 2; reconnect++) {
          f.frames.length = 0
          // The same two operations used by reattachSession, in the same order.
          f.control.replay()
          replaySubmissionReceipts(f.session)
          const replayed = f.frames.filter((frame) => frame.type === 'session:submission' && frame.id === id)
          expect(replayed).toEqual([{ ...receipt, snapshot: true }])
          expect(f.frames.findLast((frame) => frame.type === 'session:submission' && frame.id === '')?.known).toContain(
            id,
          )
        }
      } finally {
        f.control.close()
      }
    },
  )
  it('holds semantic delivery behind the native selection and releases it once after Esc redraw', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const f = fixture()
    f.control.close()
    const screen = new TerminalInputScreen(claudeInputGrammar)
    const control = new SessionCliControl(f.session, f.mod, undefined, { inputScreen: screen })
    const flush = () => new Promise<void>((resolve) => screen.flush(resolve))
    try {
      screen.output('\x1b[H\x1b[2J▔▔▔▔▔▔▔▔\r\nRewind\r\n❯ [BUG] (current)\r\nEnter to continue · Esc to cancel')
      await flush()
      f.mod.onTurn(null)
      control.submit('after Esc', 'after-esc')
      vi.advanceTimersByTime(1000)
      expect(f.mod.submit).not.toHaveBeenCalled()
      screen.output('\x1b[H\x1b[2Jhistory\r\n────────\r\n❯ \r\n────────\r\n? for shortcuts')
      await flush()
      vi.advanceTimersByTime(1000)
      expect(f.mod.submit).toHaveBeenCalledTimes(1)
    } finally {
      control.close()
      screen.dispose()
      vi.useRealTimers()
    }
  })
  const panelScreens = {
    claude: {
      grammar: claudeInputGrammar,
      panel: '▔▔▔▔▔▔▔▔\r\nRewind\r\n❯ [BUG] (current)\r\nEnter to continue · Esc to cancel',
      composer: 'history\r\n────────\r\n❯ \r\n────────\r\n? for shortcuts',
    },
    antigravity: {
      grammar: antigravityInputGrammar,
      panel: '> first question\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel',
      composer: 'history\r\n────────\r\n> \r\n────────\r\n? for shortcuts model · low',
    },
  }
  it.each([
    ['mod', 'claude'],
    ['queue', 'claude'],
    ['queue', 'antigravity'],
  ] as const)('offers a close action for a panel seen only on the screen (%s, %s grammar)', async (path, cli) => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    const f = fixture()
    f.control.close()
    const screen = new TerminalInputScreen(panelScreens[cli].grammar)
    const control =
      path === 'mod'
        ? new SessionCliControl(f.session, f.mod, undefined, { inputScreen: screen })
        : new SessionCliControl(f.session, undefined, undefined, { inputScreen: screen, holdQueue: true })
    const flush = () => new Promise<void>((resolve) => screen.flush(resolve))
    try {
      screen.output('\x1b[H\x1b[2J' + panelScreens[cli].panel)
      await flush()
      if (path === 'mod') f.mod.onTurn(null)
      control.submit('behind the panel', 'panel-id')
      vi.advanceTimersByTime(1000)
      const receipt = f.frames.findLast((frame) => frame.id === 'panel-id')
      // The panel holds the question: the chat can offer to close it.
      expect(receipt).toMatchObject({ state: 'queued', dialogEpoch: expect.any(String) })
      expect(f.write).not.toHaveBeenCalled()
      control.action('panel-id', 'close-dialog', receipt.dialogEpoch)
      expect(f.write).toHaveBeenCalledExactlyOnceWith('\x1b')
      control.action('panel-id', 'close-dialog', receipt.dialogEpoch) // a second click or client
      expect(f.write).toHaveBeenCalledOnce()
      // The panel is gone: the epoch goes with it.
      screen.output('\x1b[H\x1b[2J' + panelScreens[cli].composer)
      await flush()
      vi.advanceTimersByTime(1000)
      expect(f.frames.findLast((frame) => frame.id === 'panel-id').dialogEpoch).toBeUndefined()
    } finally {
      control.close()
      screen.dispose()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
  it.each(['manual panel', 'permission dialog', 'unknown dialog'])(
    'keeps the same question behind a %s until an explicit epoch-addressed action',
    () => {
      vi.useFakeTimers()
      const f = fixture()
      try {
        f.mod.onInputState?.('dialog')
        f.control.submit('original question', 'waiting-id')
        vi.advanceTimersByTime(1000)
        const receipt = f.frames.findLast((frame) => frame.id === 'waiting-id')
        expect(receipt).toMatchObject({
          state: 'queued',
          dialogEpoch: expect.any(String),
          warning: expect.stringContaining('action'),
        })
        expect(f.write).not.toHaveBeenCalled()
        expect(f.mod.submit).not.toHaveBeenCalled()
        f.control.action('waiting-id', 'close-dialog', receipt.dialogEpoch)
        expect(f.write).toHaveBeenCalledExactlyOnceWith('\x1b')
        f.control.action('waiting-id', 'close-dialog', receipt.dialogEpoch) // another client
        expect(f.write).toHaveBeenCalledOnce()
        f.mod.onInputState?.('ready')
        vi.advanceTimersByTime(1000)
        expect(f.mod.submit).toHaveBeenCalledOnce()
        f.control.transcript([storedPrompt('original question', 'same-question-row')])
        expect(f.frames.findLast((frame) => frame.id === 'waiting-id')).toMatchObject({
          state: 'read',
          uuid: 'same-question-row',
        })
        expect(f.frames.some((frame) => frame.id === 'waiting-id' && frame.state === 'uncertain')).toBe(false)
      } finally {
        f.control.close()
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    },
  )
  it('keeps the dialog epoch across redraws and explains a stale replacement-dialog click', () => {
    const f = fixture()
    try {
      f.mod.onInputState?.('dialog')
      f.control.submit('question', 'id')
      const old = f.frames.findLast((frame) => frame.id === 'id').dialogEpoch
      f.control.output()
      f.control.replay()
      expect(f.frames.findLast((frame) => frame.id === 'id').dialogEpoch).toBe(old)
      expect(f.write).not.toHaveBeenCalled()
      f.mod.onInputState?.('ready')
      f.mod.onInputState?.('dialog')
      f.control.action('id', 'close-dialog', old)
      expect(f.write).not.toHaveBeenCalled()
      expect(f.frames.findLast((frame) => frame.id === 'id').warning).toContain('changed')
    } finally {
      f.control.close()
    }
  })
  it('addresses a stale action only to its client and submission, including after read', () => {
    const f = fixture()
    const otherFrames: any[] = []
    const otherClient = {
      readyState: 1,
      bufferedAmount: 0,
      send: (s: string) => otherFrames.push(JSON.parse(s)),
    } as any
    try {
      f.mod.onInputState?.('dialog')
      f.control.submit('question', 'owned-id')
      const epoch = f.frames.findLast((frame) => frame.id === 'owned-id').dialogEpoch
      f.mod.onInputState?.('ready')
      f.control.transcript([storedPrompt('question', 'row')])
      const before = [...f.frames]
      f.control.action('owned-id', 'close-dialog', epoch, otherClient)
      expect(f.frames).toEqual(before)
      expect(otherFrames).toEqual([
        expect.objectContaining({ id: 'owned-id', actionRejected: true, warning: expect.stringContaining('changed') }),
      ])
      expect(f.write).not.toHaveBeenCalled()
    } finally {
      f.control.close()
    }
  })
  it.each(engineDrivers().filter((driver) => driver.id !== 'claude'))(
    'retains the native readiness adapter for $id without inventing panel ownership',
    (driver) => {
      vi.useFakeTimers()
      let wait: string | undefined = 'CLI is waiting for your action'
      const f = fixture()
      f.control.close()
      f.session.engine = driver.id
      const control = new SessionCliControl(f.session, undefined, undefined, {
        holdQueue: true,
        promptWait: () => wait,
      })
      try {
        control.nativeStatus('idle')
        control.submit('question', 'native-id')
        vi.advanceTimersByTime(200_000)
        expect(f.write).not.toHaveBeenCalled()
        expect(f.frames.some((frame) => frame.id === 'native-id' && frame.state === 'uncertain')).toBe(false)
        wait = undefined
        control.output()
        vi.advanceTimersByTime(1000)
        expect(f.write).toHaveBeenCalled()
        const writes = f.write.mock.calls.length
        control.submit('question', 'native-id')
        vi.advanceTimersByTime(1000)
        expect(f.write.mock.calls).toHaveLength(writes)
        expect(f.write.mock.calls.some(([text]) => text === '\x1b')).toBe(false)
      } finally {
        control.close()
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    },
  )

  it('silently retains native delivery and OSC when the mod is unavailable', () => {
    vi.useFakeTimers()
    vi.stubEnv('BRIDGE_CLI_MOD', '1')
    try {
      const f = fixture()
      const control = new SessionCliControl(f.session)
      expect(control.submit('Привет')).toBe(false)
      control.parser.feed('\x1b]7501;state=idle:app=claude-code\x07')
      expect(f.frames.at(-1)).toMatchObject({ cliMod: false, promptReady: true })
      vi.advanceTimersByTime(16_000)
      expect(f.frames.some((frame) => frame.type === 'session:output')).toBe(false)
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })
  it('keeps CLI diagnostics and status with the engine that owns the terminal', () => {
    vi.useFakeTimers()
    try {
      const old = fixture()
      const live = fixture()
      vi.spyOn(old.mod, 'healthy').mockReturnValue(false)
      vi.spyOn(live.mod, 'healthy').mockReturnValue(false)
      old.session.isRestarting = true
      old.mod.onUnavailable()
      old.mod.onUncertain()
      old.mod.onTurn('previous-turn')
      vi.advanceTimersByTime(15_000)
      expect(old.frames).toEqual([])
      expect(live.frames).toEqual([expect.objectContaining({ cliLink: { state: 'never', silentMs: 15_000 } })])
    } finally {
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
  it('submits text including editor context without PTY input and aborts by turn ID', () => {
    const f = fixture()
    const text = 'hello\n```json editor-context\n{"openedFile":"/a.ts","textInSelectedRange":"世界"}\n```'
    submitTextToSession(f.session, text)
    expect(f.mod.submit).toHaveBeenCalledWith(text, expect.any(Function), undefined, expect.any(Function))
    expect(f.write).not.toHaveBeenCalled()
    f.mod.onTurn('turn-a')
    writeInputToSession(f.session, '\x03')
    expect(f.mod.abort).toHaveBeenCalledWith('turn-a', expect.any(Function))
    expect(f.frames.at(-1).isWorking).toBe(true)
    f.mod.onTurn(null)
    expect(f.frames.at(-1)).toMatchObject({ isWorking: false, promptReady: true })
  })
  it('leaves native slash commands, mentions, and attachment paths on PTY', () => {
    const f = fixture()
    for (const text of ['/model', 'read @file.ts', 'image\n/tmp/image.png', 'file\nC:\\tmp\\a.pdf']) {
      expect(f.control.submit(text)).toBe(false)
    }
    expect(f.mod.submit).not.toHaveBeenCalled()
  })
  it('lets OSC refine waiting and dominate hooks, while main mod lifecycle wins working', () => {
    const f = fixture()
    f.mod.onTurn('turn')
    f.control.parser.feed('\x1b]7501;state=blocked:app=claude-code:kind=question\x07')
    expect(f.frames.at(-1)).toMatchObject({ isWorking: true, waiting: true, promptReady: false })
    const count = f.frames.length
    applyDeterministicStatus(f.session, 'Stop', {} as any)
    expect(f.frames).toHaveLength(count)
    f.control.parser.feed('\x1b]7501;state=idle:app=claude-code\x07')
    expect(f.frames.at(-1).isWorking).toBe(true)
    f.mod.onTurn(null)
    expect(f.frames.at(-1).isWorking).toBe(false)
  })
  it.each(['done', 'error'])(
    'accepts two submissions after main OSC %s, even if the mod still reports the turn',
    (end) => {
      vi.useFakeTimers()
      try {
        const f = fixture()
        f.control.parser.feed('\x1b]7501;state=working:app=claude-code\x07')
        f.mod.onTurn('finished-turn')
        f.control.parser.feed(`\x1b]7501;state=${end}:app=claude-code:id=background-task\x07`)
        expect(f.frames.at(-1)).toMatchObject({ isWorking: true, promptReady: false })
        f.control.parser.feed(`\x1b]7501;state=${end}:app=claude-code\x07`)
        f.mod.onTurn('finished-turn')
        f.control.replay()
        expect(f.frames.findLast((frame) => frame.type === 'session:activity')).toMatchObject({
          isWorking: false,
          promptReady: true,
        })

        expect(f.control.submit('first follow-up', 'first')).toBe(true)
        expect(f.control.submit('second follow-up', 'second')).toBe(true)
        f.control.transcript([storedPrompt('first follow-up', 'first-row')])
        vi.advanceTimersByTime(100)
        f.control.transcript([storedPrompt('second follow-up', 'second-row')])
        vi.advanceTimersByTime(100)
        expect(vi.mocked(f.mod.submit).mock.calls.map(([prompt, , id]) => [prompt, id])).toEqual([
          ['first follow-up', 'first'],
          ['second follow-up', 'second'],
        ])
        expect(f.write).not.toHaveBeenCalled()
        expect(f.mod.abort).not.toHaveBeenCalled()
      } finally {
        vi.clearAllTimers()
        vi.useRealTimers()
      }
    },
  )
  it.each(['done', 'error'])('does not use a delayed main OSC %s to mark a newer turn ready', (end) => {
    const f = fixture()
    f.mod.onTurn('old')
    f.control.parser.feed('\x1b]7501;state=working:app=claude-code\x07')
    f.mod.onTurn(null)
    f.mod.onTurn('new')
    f.control.parser.feed(`\x1b]7501;state=${end}:app=claude-code\x07`)
    expect(f.frames.at(-1)).toMatchObject({ isWorking: true, promptReady: false })
    f.control.parser.feed('\x1b]7501;state=working:app=claude-code\x07')
    f.control.parser.feed(`\x1b]7501;state=${end}:app=claude-code\x07`)
    expect(f.frames.at(-1)).toMatchObject({ isWorking: false, promptReady: true })
    f.control.parser.feed('\x1b]7501;state=blocked:app=claude-code:kind=permission\x07')
    expect(f.frames.at(-1)).toMatchObject({ waiting: true, promptReady: false })
    expect(f.control.submit('wait for permission')).toBe(false)
  })
  it('uses main OSC without a mod and replies outside the input coordinator', () => {
    const f = fixture()
    const control = new SessionCliControl(f.session)
    control.parser.feed('\x1b]7501;?\x07')
    expect(f.write).toHaveBeenCalledWith('\x1b]7501;?\x1b\\')
    control.parser.feed('\x1b]7501;state=working:app=claude-code\x07')
    expect(control.authoritative()).toBe(true)
    control.parser.feed('\x1b]7501;state=done:app=claude-code:id=agent\x07')
    expect(f.frames.at(-1).isWorking).toBe(true)
    control.parser.feed('\x1b]7501;state=done:app=claude-code\x07')
    expect(f.frames.at(-1).promptReady).toBe(true)
    control.parser.feed('\x1b]7501;state=clear\x07')
    expect(control.authoritative()).toBe(false)
  })
  it('tells a reattached client which receipts survive and answers a stopped session', () => {
    const f = fixture()
    expect(f.control.submit('kept', 'kept-id')).toBe(true)
    f.frames.length = 0
    f.control.replay()
    expect(f.frames.filter((frame) => frame.type === 'session:submission').at(-1)).toEqual({
      type: 'session:submission',
      sessionId: 'control',
      id: '',
      known: ['kept-id'],
      receiptWindow: expect.stringMatching(/\S/),
    })
    f.frames.length = 0
    ;(f.session as { state: string }).state = 'exited'
    submitTextToSession(f.session, 'too late', 'late-id')
    expect(f.frames).toEqual([
      expect.objectContaining({
        type: 'session:submission',
        id: 'late-id',
        state: 'cancelled',
        rejected: true,
        cancelable: false,
        createdAt: expect.any(Number),
      }),
    ])
  })
  it('guards terminal attachment paths and commands with the same ID readiness handshake', () => {
    for (const [id, text] of <[string, string][]>[
      ['att', 'what is in it?\n/tmp/bridge-upload-x/attach.txt'],
      ['win', 'and this?\nC:\\Users\\u\\AppData\\Local\\Temp\\bridge-upload-y\\attach.txt'],
      ['cmd', '/model'],
    ]) {
      const f = fixture()
      submitTextToSession(f.session, text, id)
      const receipt = f.frames.filter((frame) => frame.type === 'session:submission').at(-1)
      expect(receipt).toMatchObject({ id, state: 'sending' })
      expect(receipt).not.toHaveProperty('warning')
      expect(f.mod.submit).toHaveBeenCalledWith(
        text,
        expect.any(Function),
        id,
        expect.any(Function),
        expect.any(Function),
        text,
        expect.any(Function),
      )
      expect(f.session.pty.write).not.toHaveBeenCalled()
    }
  })
  it('waits for startup before rejecting an unavailable transport without terminal fallback', () => {
    vi.useFakeTimers()
    const f = fixture()
    ;(f.mod as { healthy: () => boolean }).healthy = () => false
    try {
      submitTextToSession(f.session, 'plain words', 'plain-id')
      expect(f.frames.at(-1)).toMatchObject({ id: 'plain-id', state: 'queued' })
      vi.advanceTimersByTime(30_100)
      expect(f.frames.findLast((frame) => frame.type === 'session:submission')).toMatchObject({
        id: 'plain-id',
        state: 'cancelled',
        rejected: true,
        warning: expect.stringContaining('delivery connection did not become ready'),
      })
      expect(f.write).not.toHaveBeenCalled()
    } finally {
      f.control.close()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
  it('preserves a second client draft created after arm and before terminal delivery', () => {
    const f = fixture()
    const done = vi.fn()
    try {
      writeInputToSession(f.session, 'second client draft')
      f.mod.terminalDelivery!.send('/model', done)
      expect(done).toHaveBeenCalledExactlyOnceWith('waiting')
      expect(f.write.mock.calls.some(([text]) => text.includes('\x15'))).toBe(false)
    } finally {
      f.control.close()
    }
  })
  it('keeps a command waiting while Bridge types its own', () => {
    vi.useFakeTimers()
    const f = fixture()
    const done = vi.fn()
    try {
      setSessionPromptReady(f.session, true)
      requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
      vi.advanceTimersByTime(10)
      expect(f.write.mock.calls).toEqual([['\x15']])
      f.mod.terminalDelivery!.send('/context', done)
      expect(done).toHaveBeenCalledExactlyOnceWith('waiting')
      vi.advanceTimersByTime(5000)
      expect(f.write.mock.calls.filter(([text]) => text.includes('/context'))).toEqual([])
    } finally {
      f.control.close()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
  it('defers terminal delivery when a permission dialog appears after arm', () => {
    const f = fixture()
    const done = vi.fn()
    try {
      f.mod.onInputState?.('ready')
      f.mod.onInputState?.('dialog')
      f.mod.terminalDelivery!.send('/model', done)
      expect(done).toHaveBeenCalledExactlyOnceWith('waiting')
      expect(f.write).not.toHaveBeenCalled()
    } finally {
      f.control.close()
    }
  })
  it.each([25, 100])('stops PTY input if a dialog appears %i ms into the transaction', (delay) => {
    vi.useFakeTimers()
    const f = fixture()
    const done = vi.fn()
    try {
      f.mod.onInputState?.('ready')
      f.mod.terminalDelivery!.send('/model', done)
      vi.advanceTimersByTime(delay)
      f.mod.onInputState?.('dialog')
      // Without PTY echo, Enter is attempted after the 2 s hard timer. The
      // readiness guard then retains the transaction for another bounded 2 s.
      vi.advanceTimersByTime(1000)
      expect(done).not.toHaveBeenCalled()
      vi.advanceTimersByTime(3000)
      expect(f.write.mock.calls.some(([text]) => text === '\r')).toBe(false)
      if (delay < 50) expect(f.write.mock.calls.some(([text]) => text.includes('/model'))).toBe(false)
      expect(done).toHaveBeenCalledExactlyOnceWith('waiting', undefined)
    } finally {
      f.control.close()
      vi.clearAllTimers()
      vi.useRealTimers()
    }
  })
  it('keeps a preexisting dialog visible across the initial idle heartbeat', () => {
    const f = fixture()
    try {
      f.control.parser.feed('\x1b]7501;state=blocked:app=claude-code:kind=permission\x07')
      f.mod.onTurn(null)
      f.control.submit('wait for permission', 'waiting-id')
      expect(f.frames.findLast((frame) => frame.id === 'waiting-id')).toMatchObject({
        state: 'queued',
        warning: expect.stringContaining('action'),
      })
      expect(f.mod.submit).not.toHaveBeenCalled()
    } finally {
      f.control.close()
    }
  })
})
