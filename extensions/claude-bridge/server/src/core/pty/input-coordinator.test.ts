import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearSessionInputState,
  getSessionInputSnapshot,
  notifySessionAttachmentChanged,
  notifyAfterPreparation,
  prepareAtFirstPrompt,
  reconcileSessionInputSurface,
  requestMaintenanceSubmission,
  submitCoordinatedText,
  setSessionPromptReady,
  setSessionInputGuard,
} from './session-input-coordinator'
import type { PreparationControl, PreparationOutcome } from './session-input-coordinator'
import { submitTextToSession, writeInputToSession } from './session-io'
import type { PtySession } from '../types/pty'
import { SessionCliControl } from './session-cli-control'
import { PromptFooter } from './prompt-footer'
import { TerminalInputScreen } from './terminal-input-screen'
import { claudeInputGrammar } from './claude-input-grammar'
import { antigravityInputGrammar } from './antigravity-permission-mode'
import redraw from './__fixtures__/antigravity-r29-composer-redraw.json'
import { VirtualPty } from '../codex/virtual-pty'

vi.mock('./antigravity-catalog', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./antigravity-catalog')>()),
  lastAntigravityModels: () => [{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }],
}))

const CLEAR_SETTLE_MS = 50
const ECHO_QUIET_MS = 80
const POST_ENTER_SETTLE_MS = 80
const MAINTENANCE_QUIET_MS = 300

function fakePty() {
  const writes: string[] = []
  let onDataCb: ((data: string) => void) | null = null
  const pty = {
    write: (data: string) => {
      writes.push(data)
    },
    onData: (callback: (data: string) => void) => {
      onDataCb = callback
      return {
        dispose: () => {
          if (onDataCb === callback) onDataCb = null
        },
      }
    },
  }
  const session = {
    id: 'session-1',
    state: 'running',
    pty,
    ws: { readyState: 0, bufferedAmount: 0, send: vi.fn() },
    lastActivityAt: new Date(),
    detachedAt: null,
  } as unknown as PtySession
  // These cases exercise transactions in an already-started CLI.
  setSessionPromptReady(session, true)
  return {
    session,
    writes,
    echo: (data: string) => onDataCb?.(data),
    pastes: () => writes.filter((write) => write.startsWith('\x1b[200~')),
  }
}

function finishSubmission(f: ReturnType<typeof fakePty>, echo: string): void {
  vi.advanceTimersByTime(CLEAR_SETTLE_MS)
  f.echo(echo)
  vi.advanceTimersByTime(ECHO_QUIET_MS + POST_ENTER_SETTLE_MS)
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-08-05T00:00:00Z'))
})
afterEach(() => {
  vi.useRealTimers()
})

describe('PTY input coordinator', () => {
  it('admits the native steering key during a busy turn while ordinary prompt admission is blocked', () => {
    const f = fakePty()
    const control = new SessionCliControl(f.session, undefined, undefined, {
      promptWait: () => 'Waiting for the current turn',
      steering: { key: '\x1bm', wait: () => undefined },
    })
    const delivered = vi.fn()
    submitCoordinatedText(f.session, 'same turn clarification', delivered, undefined, undefined, '\x1bm')
    finishSubmission(f, 'same turn clarification')
    expect(f.pastes()).toEqual(['\x1b[200~same turn clarification\x1b[201~'])
    expect(f.writes).toContain('\x1bm')
    expect(f.writes).not.toContain('\x03')
    expect(delivered).toHaveBeenCalledExactlyOnceWith(true)
    control.close()
  })
  it.each(['ordinary', 'blocked', 'unavailable'] as const)('keeps %s input out of the busy composer', (kind) => {
    const f = fakePty()
    const control = new SessionCliControl(f.session, undefined, undefined, {
      promptWait: () => 'Waiting for the current turn',
      steering: { key: '\x1bm', wait: () => (kind === 'unavailable' ? 'Native input unavailable' : undefined) },
    })
    if (kind === 'blocked') control.nativeStatus('blocked')
    const delivered = vi.fn()
    submitCoordinatedText(
      f.session,
      'must not send',
      delivered,
      undefined,
      undefined,
      kind === 'ordinary' ? undefined : '\x1bm',
    )
    finishSubmission(f, 'must not send')
    expect(f.pastes()).toEqual([])
    expect(f.writes).not.toContain('\x1bm')
    expect(delivered).not.toHaveBeenCalledWith(true)
    control.close()
  })
  it.each(['rewind', 'model', 'permissions'])(
    'owns the admitted composer before its recorded clear redraw following native %s',
    async () => {
      const f = fakePty()
      f.session.engine = 'antigravity'
      const footer = new PromptFooter({ grammar: antigravityInputGrammar })
      footer.resize(104, 30)
      const flush = async () => {
        let done = false
        footer.screen.flush(() => {
          done = true
        })
        await vi.advanceTimersByTimeAsync(10)
        expect(done).toBe(true)
      }
      for (const chunk of redraw.ready) footer.output(chunk)
      await flush()
      await vi.advanceTimersByTimeAsync(301)
      expect(footer.screen.current).toMatchObject({ kind: 'composer', complete: true })
      expect(footer.wait(0)).toBeUndefined()
      const control = new SessionCliControl(f.session, undefined, undefined, {
        promptWait: () => footer.wait(0),
      })
      const write = f.session.pty.write.bind(f.session.pty)
      f.session.pty.write = (data) => {
        write(data)
        // R29: Ctrl+U clears the restored/context draft, then the CLI redraws
        // its composer in multiple synchronized-output frames.
        if (data === '\x15') footer.output(redraw.redraw)
      }
      const delivered = vi.fn()
      submitCoordinatedText(f.session, 'ordinary message after native command', delivered)
      await flush()
      expect(footer.screen.current.complete).toBe(false)
      expect(footer.wait(0)).toBeDefined()
      finishSubmission(f, 'ordinary message after native command')
      vi.advanceTimersByTime(2500)
      expect(f.pastes()).toEqual(['\x1b[200~ordinary message after native command\x1b[201~'])
      expect(f.writes.filter((value) => value === '\r')).toHaveLength(1)
      expect(delivered).toHaveBeenCalledExactlyOnceWith(true)
      control.close()
      footer.dispose()
    },
  )
  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: an idle turn cannot steal an open panel; a returned empty editor releases the next send',
    (engine) => {
      const f = fakePty()
      f.session.engine = engine
      reconcileSessionInputSurface(f.session, { kind: 'panel', revision: 1, panel: 1, returned: 0 })
      writeInputToSession(f.session, '\x1b[A\x1b')
      setSessionPromptReady(f.session, true)
      const accepted = vi.fn()
      submitCoordinatedText(f.session, 'after escape', accepted)
      vi.advanceTimersByTime(1000)
      expect(f.pastes()).toEqual([])
      reconcileSessionInputSurface(f.session, { kind: 'composer', revision: 2, panel: 1, returned: 1, draft: '' })
      setSessionPromptReady(f.session, true)
      vi.advanceTimersByTime(CLEAR_SETTLE_MS)
      const before = { kind: 'composer' as const, revision: 2, panel: 1, returned: 1, draft: '' }
      reconcileSessionInputSurface(f.session, { ...before, revision: 3, draft: 'after escape', complete: true })
      f.echo('after escape')
      vi.advanceTimersByTime(ECHO_QUIET_MS + POST_ENTER_SETTLE_MS)
      expect(accepted).toHaveBeenCalledExactlyOnceWith(true, before)
      expect(f.pastes()).toEqual(['\x1b[200~after escape\x1b[201~'])
      clearSessionInputState(f.session)
    },
  )

  it.each(
    (['claude', 'codex', 'antigravity'] as const).flatMap((engine) =>
      ['clear', 'paste', 'enter'].map((phase) => ({ engine, phase })),
    ),
  )('$engine checks ownership when $phase paints an unidentified selection', ({ engine, phase }) => {
    const f = fakePty()
    f.session.engine = engine
    const before = { kind: 'composer' as const, revision: 2, panel: 0, returned: 0, draft: '' }
    reconcileSessionInputSurface(f.session, before)
    const write = f.session.pty.write.bind(f.session.pty)
    f.session.pty.write = (data) => {
      write(data)
      if (
        (phase === 'clear' && data === '\x15') ||
        (phase === 'paste' && typeof data === 'string' && data.startsWith('\x1b[200~')) ||
        (phase === 'enter' && data === '\r')
      ) {
        reconcileSessionInputSurface(f.session, { kind: 'panel', revision: 3, panel: 1, returned: 0 })
      }
    }
    const accepted = vi.fn()
    const prepared = vi.fn()
    submitCoordinatedText(f.session, '/rewind', accepted, () => ({ text: '/rewind', accepted: prepared }))
    finishSubmission(f, '/rewind')
    if (engine === 'antigravity' && phase !== 'enter') {
      // No evidence that this panel is a completion for /rewind.
      vi.advanceTimersByTime(3000)
      expect(f.writes).not.toContain('\r')
      expect(prepared).not.toHaveBeenCalled()
      expect(accepted).toHaveBeenCalledExactlyOnceWith(false)
    } else {
      expect(prepared).toHaveBeenCalledOnce()
      expect(accepted).toHaveBeenCalledExactlyOnceWith(true, before)
      expect(accepted.mock.calls[0]![1]).not.toBe(before)
    }
    clearSessionInputState(f.session)
  })

  // ChatGPT's console is our log of its thread: it holds no typed text (the
  // app-server has no terminal composer). Keys typed there were counted as a
  // draft that nothing could clear, holding mode changes and queued sends.
  it('a console that holds no typed text never has a draft', () => {
    const f = fakePty()
    f.session.engine = 'codex'
    const console = new VirtualPty({ interrupt: vi.fn(), stop: async () => 0 })
    ;(f.session as { pty: unknown }).pty = console.asPty()
    writeInputToSession(f.session, 'typed into the log')
    writeInputToSession(f.session, '\x1b[A')
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
    clearSessionInputState(f.session)
  })

  // Live 1.0.167: the case above with Claude's real screen. Its renderer
  // rewrote only the prompt row (bytes recorded from the console), the screen
  // never saw the editor as fresh again, and a message waited behind "The
  // terminal composer has a draft" with an empty composer on screen.
  it('claude: typed and erased on the real screen, the console holds no draft', async () => {
    const f = fakePty()
    f.session.engine = 'claude'
    const screen = new TerminalInputScreen(claudeInputGrammar)
    const control = new SessionCliControl(f.session, undefined, undefined, { inputScreen: screen })
    const shown = async (bytes: string) => {
      screen.output(bytes)
      await vi.advanceTimersByTimeAsync(20)
    }
    const history = Array.from({ length: 15 }, (_, i) => `history ${i}`)
    await shown('\x1b[H\x1b[2J' + [...history, '────────', '❯ ', '────────', '? for shortcuts'].join('\r\n'))
    writeInputToSession(f.session, 'xyz')
    await shown('\x1b[H\r\x1b[2C\x1b[16Bxyz\x1b[7m \x1b[27m\x1b[20;1H\x1b[17;6H')
    await vi.advanceTimersByTimeAsync(200)
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
    writeInputToSession(f.session, '\x7f\x7f\x7f')
    await shown('\x1b[H\r\x1b[2C\x1b[16B\x1b[7m \x1b[27m\x1b[K\x1b[20;1H\x1b[17;3H')
    await vi.advanceTimersByTimeAsync(200)
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
    control.close()
    screen.dispose()
    clearSessionInputState(f.session)
  })

  // Live 1.0.165: answering Claude's "Exit plan mode?" with a digit, or typing
  // and erasing, left the console "dirty" with an empty composer on screen; the
  // queue and mode changes waited for Ctrl+U. The draft is what the CLI shows.
  describe.each(['claude', 'antigravity'] as const)('%s: the console draft is what its composer shows', (engine) => {
    const composer = (draft: string, revision: number) =>
      ({ kind: 'composer', revision, panel: 0, returned: 0, draft, complete: true }) as const

    it('a digit answering a CLI dialog leaves no draft once the empty composer is back', () => {
      const f = fakePty()
      f.session.engine = engine
      reconcileSessionInputSurface(f.session, composer('', 1))
      // The dialog is not one the grammar knows as a panel: the screen is unknown.
      reconcileSessionInputSurface(f.session, { kind: 'unknown', revision: 2, panel: 0, returned: 0, complete: false })
      writeInputToSession(f.session, '2')
      vi.advanceTimersByTime(20)
      reconcileSessionInputSurface(f.session, composer('', 3))
      vi.advanceTimersByTime(200)
      expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
      requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
      vi.advanceTimersByTime(MAINTENANCE_QUIET_MS + CLEAR_SETTLE_MS)
      expect(f.pastes()).toEqual(['\x1b[200~/reload-skills\x1b[201~'])
      clearSessionInputState(f.session)
    })

    it('text typed and erased leaves no draft', () => {
      const f = fakePty()
      f.session.engine = engine
      reconcileSessionInputSurface(f.session, composer('', 1))
      writeInputToSession(f.session, 'abc')
      reconcileSessionInputSurface(f.session, composer('abc', 2))
      vi.advanceTimersByTime(200)
      expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
      writeInputToSession(f.session, '\x7f\x7f\x7f')
      reconcileSessionInputSurface(f.session, composer('', 3))
      vi.advanceTimersByTime(200)
      expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
      clearSessionInputState(f.session)
    })

    it('an empty frame painted before the echo of a key does not erase the draft', () => {
      const f = fakePty()
      f.session.engine = engine
      writeInputToSession(f.session, 'x')
      reconcileSessionInputSurface(f.session, composer('', 1))
      reconcileSessionInputSurface(f.session, composer('x', 2))
      vi.advanceTimersByTime(200)
      expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
      clearSessionInputState(f.session)
    })

    it('keys that answer an open panel are not a draft', () => {
      const f = fakePty()
      f.session.engine = engine
      reconcileSessionInputSurface(f.session, { kind: 'panel', revision: 1, panel: 1, returned: 0, complete: true })
      writeInputToSession(f.session, '2')
      expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
      clearSessionInputState(f.session)
    })
  })

  it('a returned nonempty native draft remains owned by the user', () => {
    const f = fakePty()
    writeInputToSession(f.session, 'draft')
    reconcileSessionInputSurface(f.session, { kind: 'panel', revision: 1, panel: 1, returned: 0 })
    reconcileSessionInputSurface(f.session, {
      kind: 'composer',
      revision: 2,
      panel: 1,
      returned: 1,
      draft: 'restored draft',
    })
    setSessionPromptReady(f.session, true)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
    vi.advanceTimersByTime(1000)
    expect(f.pastes()).toEqual([])
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
    clearSessionInputState(f.session)
  })
  it.each(['\r', '\x1bm'])('serializes paste and submit key %j before the next message', (key) => {
    const f = fakePty()
    const accepted = vi.fn()
    submitCoordinatedText(f.session, 'first', accepted, undefined, undefined, key)
    submitCoordinatedText(f.session, 'second')
    finishSubmission(f, 'first')
    expect(accepted).toHaveBeenCalledExactlyOnceWith(true)
    expect(f.writes.slice(0, 3)).toEqual(['\x15', '\x1b[200~first\x1b[201~', key])
    finishSubmission(f, 'second')
    expect(f.writes).toContain('\x1b[200~second\x1b[201~')
    expect(f.writes.at(-1)).toBe('\r')
    clearSessionInputState(f.session)
  })
  it('finishes its own paste when that input opens command completion', () => {
    const f = fakePty()
    let panel: string | undefined
    const control = new SessionCliControl(f.session, undefined, undefined, {
      promptWait: () => panel,
    })
    const result = vi.fn()
    submitCoordinatedText(f.session, '/compact', result)
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    panel = 'menu'
    f.echo('menu')
    vi.advanceTimersByTime(5000)
    expect(f.pastes()).toEqual(['\x1b[200~/compact\x1b[201~'])
    expect(f.writes.filter((data) => data === '\r')).toHaveLength(1)
    expect(result).toHaveBeenCalledExactlyOnceWith(true)
    control.close()
  })

  it.each(['before paste', 'after paste'])('a native permission revokes ownership %s', (point) => {
    const f = fakePty()
    const control = new SessionCliControl(f.session, undefined, undefined, { programStatusApp: 'test-cli' })
    const result = vi.fn()
    submitCoordinatedText(f.session, 'question', result)
    if (point === 'after paste') vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    control.parser.feed('\x1b]7501;app=test-cli:state=blocked:kind=permission\x07')
    f.echo('permission')
    vi.advanceTimersByTime(5000)
    expect(f.writes).not.toContain('\r')
    if (point === 'before paste') expect(f.pastes()).toEqual([])
    expect(result).toHaveBeenCalledExactlyOnceWith(false)
    control.close()
  })

  it('does not acquire a foreign menu or inherit ownership from a previous send', () => {
    const f = fakePty()
    let panel: string | undefined
    const control = new SessionCliControl(f.session, undefined, undefined, {
      promptWait: () => panel,
    })
    const first = vi.fn()
    submitCoordinatedText(f.session, 'first', first)
    finishSubmission(f, 'first')
    expect(first).toHaveBeenCalledExactlyOnceWith(true)
    panel = 'menu'
    const before = [...f.writes]
    const next = vi.fn()
    submitCoordinatedText(f.session, 'next', next)
    vi.advanceTimersByTime(5000)
    expect(next).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.writes).toEqual(before)
    control.close()
  })

  it.each(['before paste', 'before Enter'])('keeps one transaction through a temporary redraw %s', (point) => {
    const f = fakePty()
    let free = true
    setSessionInputGuard(f.session, () => free)
    const result = vi.fn()
    submitCoordinatedText(f.session, 'same question', result)
    if (point === 'before paste') free = false
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    if (point === 'before Enter') free = false
    f.echo('same question')
    vi.advanceTimersByTime(300)
    expect(result).not.toHaveBeenCalled()
    expect(f.writes).not.toContain('\r')
    free = true
    vi.advanceTimersByTime(50)
    f.echo('same question')
    vi.advanceTimersByTime(ECHO_QUIET_MS + POST_ENTER_SETTLE_MS)
    expect(result).toHaveBeenCalledExactlyOnceWith(true)
    expect(f.pastes()).toEqual(['\x1b[200~same question\x1b[201~'])
    expect(f.writes.filter((data) => data === '\r')).toHaveLength(1)
    expect(f.writes.filter((data) => data === '\x15')).toHaveLength(1)
  })

  it.each(['interrupt', 'teardown'])('cancels a pending Enter readiness wait on %s', (reason) => {
    const f = fakePty()
    let free = true
    setSessionInputGuard(f.session, () => free)
    const result = vi.fn()
    submitCoordinatedText(f.session, 'question', result)
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    free = false
    f.echo('question')
    vi.advanceTimersByTime(ECHO_QUIET_MS)
    expect(result).not.toHaveBeenCalled()
    if (reason === 'interrupt') writeInputToSession(f.session, '\x03')
    else clearSessionInputState(f.session)
    free = true
    vi.advanceTimersByTime(5000)
    expect(result).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.writes).not.toContain('\r')
  })

  it.each(['before clear', 'before paste', 'before Enter'])(
    'rechecks the session dialog guard %s for every sender',
    (point) => {
      const f = fakePty()
      let free = point !== 'before clear'
      setSessionInputGuard(f.session, () => free)
      const result = vi.fn()
      submitCoordinatedText(f.session, 'question', result)
      if (point === 'before paste') free = false
      vi.advanceTimersByTime(CLEAR_SETTLE_MS)
      if (point === 'before Enter') free = false
      f.echo('question')
      vi.advanceTimersByTime(3000)
      expect(f.writes).not.toContain('\r')
      expect(result).toHaveBeenCalledExactlyOnceWith(false)
      if (point === 'before clear') expect(f.writes).toEqual([])
      if (point === 'before paste') expect(f.pastes()).toEqual([])
    },
  )

  it.each([
    ['Esc then delayed Ctrl+U', '\x1b', 1500, '\x15', false],
    ['Esc then Ctrl+U', '\x1b', 0, '\x15', false],
    ['Esc then Ctrl+C', '\x1b', 0, '\x03', false],
    ['Esc Esc then Ctrl+U', '\x1b\x1b', 0, '\x15', false],
    ['Esc then text', '\x1b', 0, 'text', true],
    ['expired CSI then text', '\x1b[', 1500, 'A', true],
  ] as const)('%s does not swallow an edit control or ordinary text', (_name, prefix, pause, next, dirty) => {
    const f = fakePty()
    if (!dirty) writeInputToSession(f.session, 'draft')
    writeInputToSession(f.session, prefix)
    vi.advanceTimersByTime(pause)
    writeInputToSession(f.session, next)
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(dirty)
  })

  it('teardown refuses active and queued sends exactly once without writing again', () => {
    const f = fakePty()
    const active = vi.fn()
    const queued = vi.fn()
    submitCoordinatedText(f.session, 'active', active)
    submitCoordinatedText(f.session, 'queued', queued)
    const before = [...f.writes]
    clearSessionInputState(f.session)
    clearSessionInputState(f.session)
    vi.advanceTimersByTime(5000)
    expect(active).toHaveBeenCalledExactlyOnceWith(false)
    expect(queued).toHaveBeenCalledExactlyOnceWith(false)
    expect(f.writes).toEqual(before)
  })
  it('rejects an oversized prepared B and wakes C after A releases the prompt', () => {
    const f = fakePty()
    const accepted = vi.fn()
    const written = vi.fn()
    submitCoordinatedText(f.session, 'A')
    submitCoordinatedText(f.session, 'B', written, () => ({ text: 'x'.repeat(131_073), accepted }))
    submitCoordinatedText(f.session, 'C')
    finishSubmission(f, 'A')
    expect(written).toHaveBeenCalledExactlyOnceWith(false)
    expect(accepted).not.toHaveBeenCalled()
    finishSubmission(f, 'C')
    expect(f.pastes()).toEqual(['\x1b[200~A\x1b[201~', '\x1b[200~C\x1b[201~'])
    expect(getSessionInputSnapshot(f.session).queuedSubmissions).toBe(0)
  })
  it.each(
    ['\x1b[A', '\x1b[B', '\x1bOA', '\x1bOB'].flatMap((sequence) =>
      Array.from({ length: sequence.length - 1 }, (_, n) => [sequence, n + 1] as const),
    ),
  )('never creates a draft for a menu arrow %j split at %i', (sequence, split) => {
    const f = fakePty()
    f.session.arrowsNavigate = () => true
    writeInputToSession(f.session, sequence.slice(0, split))
    // The menu can disappear between the prefix and final byte.
    f.session.arrowsNavigate = () => false
    writeInputToSession(f.session, sequence.slice(split))
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
    submitTextToSession(f.session, 'next question')
    finishSubmission(f, 'next question')
    expect(f.pastes()).toHaveLength(1)
  })
  it.each([0, 25, 50, 100])('retains an accepted generation interrupted %i ms before Enter', (delay) => {
    const f = fakePty()
    const release = vi.fn()
    const apply = vi.fn(() => {
      if (release.mock.calls.length) throw new Error('generation disposed before Enter')
      return true
    })
    requestMaintenanceSubmission(f.session, 'reload-skills', '/skills reload', undefined, false, apply, release)
    vi.advanceTimersByTime(1 + delay)
    f.echo('reload')
    expect(release).not.toHaveBeenCalled()
    writeInputToSession(f.session, '\x03')
    vi.advanceTimersByTime(MAINTENANCE_QUIET_MS)
    finishSubmission(f, 'reload')
    expect(apply).toHaveBeenCalledTimes(2)
    expect(f.writes.filter((item) => item === '\r')).toHaveLength(1)
    expect(release).toHaveBeenCalledTimes(1)
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual([])
    clearSessionInputState(f.session)
  })

  it('consumes maintenance on Enter even when Ctrl+C arrives during its settle window', () => {
    const f = fakePty()
    const release = vi.fn()
    const apply = vi.fn(() => true)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/skills reload', undefined, false, apply, release)
    vi.advanceTimersByTime(1 + CLEAR_SETTLE_MS)
    f.echo('reload')
    vi.advanceTimersByTime(ECHO_QUIET_MS)
    writeInputToSession(f.session, '\x03')
    setSessionPromptReady(f.session, true)
    vi.advanceTimersByTime(3000)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual([])
    clearSessionInputState(f.session)
  })

  it('retries a transient application error without disposing the accepted generation', () => {
    const f = fakePty()
    const release = vi.fn()
    const apply = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('EIO apply')
      })
      .mockReturnValue(true)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/skills reload', undefined, false, apply, release)
    expect(() => vi.advanceTimersByTime(1)).not.toThrow()
    expect(release).not.toHaveBeenCalled()
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual(['reload-skills'])
    vi.advanceTimersByTime(1000)
    finishSubmission(f, 'reload')
    expect(apply).toHaveBeenCalledTimes(2)
    expect(f.writes.filter((item) => item === '\r')).toHaveLength(1)
    expect(release).toHaveBeenCalledTimes(1)
    clearSessionInputState(f.session)
  })

  it('owns the replacement even when cleanup of the previous generation fails', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, false)
    const oldCleanup = vi
      .fn()
      .mockImplementationOnce(() => {
        throw new Error('EPERM cleanup')
      })
      .mockReturnValue(undefined)
    const nextApply = vi.fn(() => true)
    const nextCleanup = vi.fn()
    requestMaintenanceSubmission(f.session, 'reload-skills', '/old', undefined, false, () => true, oldCleanup)
    expect(() =>
      requestMaintenanceSubmission(f.session, 'reload-skills', '/new', undefined, false, nextApply, nextCleanup),
    ).not.toThrow()
    setSessionPromptReady(f.session, true)
    vi.advanceTimersByTime(1001)
    finishSubmission(f, 'new')
    expect(oldCleanup).toHaveBeenCalledTimes(2)
    expect(nextApply).toHaveBeenCalledTimes(1)
    expect(f.pastes()).toEqual(['\x1b[200~/new\x1b[201~'])
    expect(nextCleanup).toHaveBeenCalledTimes(1)
    clearSessionInputState(f.session)
  })

  it('retries an accepted generation when its native Enter write fails', () => {
    const f = fakePty()
    const original = f.session.pty.write.bind(f.session.pty)
    let fail = true
    f.session.pty.write = (data) => {
      if (data === '\r' && fail) {
        fail = false
        throw new Error('EIO Enter')
      }
      original(data)
    }
    const apply = vi.fn(() => true)
    const release = vi.fn()
    requestMaintenanceSubmission(f.session, 'reload-skills', '/skills reload', undefined, false, apply, release)
    vi.advanceTimersByTime(1)
    finishSubmission(f, 'reload')
    expect(release).not.toHaveBeenCalled()
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual(['reload-skills'])
    vi.advanceTimersByTime(1000)
    finishSubmission(f, 'reload')
    expect(apply).toHaveBeenCalledTimes(2)
    expect(f.writes.filter((data) => data === '\r')).toHaveLength(1)
    expect(release).toHaveBeenCalledTimes(1)
    clearSessionInputState(f.session)
  })

  it('releases a rejected maintenance generation and can apply the next one', () => {
    const f = fakePty()
    const release = vi.fn()
    const rejected = vi.fn(() => false)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills', undefined, false, rejected, release)
    vi.advanceTimersByTime(1)
    expect(rejected).toHaveBeenCalledTimes(1)
    expect(release).toHaveBeenCalledTimes(1)
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual([])
    expect(f.writes).toEqual([])
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills', undefined, false, () => true)
    vi.advanceTimersByTime(1)
    finishSubmission(f, 'reload')
    expect(f.pastes()).toEqual(['\x1b[200~/reload-skills\x1b[201~'])
  })

  it('disposes replaced and abandoned generations without applying either', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, false)
    const apply = vi.fn()
    const first = vi.fn()
    const second = vi.fn()
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills', undefined, false, apply, first)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills', undefined, false, apply, second)
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).not.toHaveBeenCalled()
    clearSessionInputState(f.session)
    expect(second).toHaveBeenCalledTimes(1)
    expect(apply).not.toHaveBeenCalled()
  })

  it("holds messages and typed keys while a driver's preparation runs at the first prompt", async () => {
    const f = fakePty()
    setSessionPromptReady(f.session, false)
    let done!: () => void
    const run = vi.fn(() => new Promise<PreparationOutcome>((resolve) => (done = () => resolve('done'))))
    prepareAtFirstPrompt(f.session, run)
    submitTextToSession(f.session, 'first message')
    expect(run).not.toHaveBeenCalled()
    setSessionPromptReady(f.session, true)
    expect(run).toHaveBeenCalledTimes(1)
    expect(getSessionInputSnapshot(f.session)).toMatchObject({ activeKind: 'preparation', queuedSubmissions: 1 })
    // A later prompt report does not start the message or a second preparation.
    setSessionPromptReady(f.session, true)
    writeInputToSession(f.session, 'k')
    vi.advanceTimersByTime(5000)
    expect(f.writes).toEqual([])
    done()
    await vi.waitFor(() => expect(f.writes[0]).toBe('k'))
    expect(f.writes[1]).toBe('\x15')
    finishSubmission(f, 'first message')
    expect(f.pastes()).toEqual(['\x1b[200~first message\x1b[201~'])
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('reports startup readiness once, after the prompt guard releases input', async () => {
    const f = fakePty()
    let free = false
    setSessionInputGuard(f.session, () => free)
    prepareAtFirstPrompt(f.session, async () => 'done')
    const previous = vi.fn()
    const ready = vi.fn(() => getSessionInputSnapshot(f.session).activeKind)
    notifyAfterPreparation(f.session, previous)
    notifyAfterPreparation(f.session, ready)
    await vi.advanceTimersByTimeAsync(300)
    expect(ready).not.toHaveBeenCalled()
    free = true
    await vi.advanceTimersByTimeAsync(100)
    expect(previous).not.toHaveBeenCalled()
    expect(ready).toHaveBeenCalledTimes(1)
    expect(ready).toHaveReturnedWith(null)
  })

  it('keeps prepared input until the driver confirms its returned prompt is ready', async () => {
    const f = fakePty()
    let free = false
    setSessionInputGuard(f.session, () => free)
    let done!: (outcome: PreparationOutcome) => void
    prepareAtFirstPrompt(f.session, () => new Promise((resolve) => (done = resolve)))
    const written = vi.fn()
    submitCoordinatedText(f.session, 'same first question', written)
    done('done')
    await vi.advanceTimersByTimeAsync(300)
    expect(f.writes).toEqual([])
    expect(written).not.toHaveBeenCalled()
    free = true
    await vi.advanceTimersByTimeAsync(50)
    finishSubmission(f, 'same first question')
    expect(f.pastes()).toEqual(['\x1b[200~same first question\x1b[201~'])
    expect(written).toHaveBeenCalledExactlyOnceWith(true)
  })

  it.each(['timeout', 'teardown', 'interrupt'])(
    'does not release prepared input without a ready prompt after %s',
    async (end) => {
      const f = fakePty()
      let free = false
      setSessionInputGuard(f.session, () => free)
      prepareAtFirstPrompt(f.session, async () => 'done')
      const written = vi.fn()
      submitCoordinatedText(f.session, 'held question', written)
      writeInputToSession(f.session, 'held keys')
      await vi.advanceTimersByTimeAsync(300)
      if (end === 'teardown') clearSessionInputState(f.session)
      if (end === 'interrupt') writeInputToSession(f.session, '\x03')
      await vi.advanceTimersByTimeAsync(2000)
      free = true
      await vi.advanceTimersByTimeAsync(2000)
      expect(f.writes).toEqual(end === 'interrupt' ? ['\x03'] : [])
      expect(written).toHaveBeenCalledExactlyOnceWith(false)
      expect(getSessionInputSnapshot(f.session)).toMatchObject({ activeKind: null, queuedSubmissions: 0 })
    },
  )

  it('keeps the input held after Ctrl+C until the cancelled preparation settles, then prepares the next message', async () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    const controls: PreparationControl[] = []
    const settle: Array<(outcome: PreparationOutcome) => void> = []
    prepareAtFirstPrompt(f.session, (control) => {
      controls.push(control)
      return new Promise<PreparationOutcome>((resolve) => settle.push(resolve))
    })
    submitTextToSession(f.session, 'before ctrl+c')
    writeInputToSession(f.session, '\x03')
    // Cancelled, not ended; the key is not typed into the driver's screen, and
    // what was held before it is dropped.
    expect(controls[0]!.cancelled.aborted).toBe(true)
    expect(controls[0]!.ended.aborted).toBe(false)
    expect(getSessionInputSnapshot(f.session)).toMatchObject({ activeKind: 'preparation', queuedSubmissions: 0 })
    // Sent while the driver restores its screen: held, not typed.
    submitTextToSession(f.session, 'after ctrl+c')
    expect(controls[0]!.held()).toEqual(['after ctrl+c'])
    vi.advanceTimersByTime(5000)
    expect(f.writes).toEqual([])
    // The work did not finish: it runs once more before the held message.
    settle[0]!('again')
    await vi.waitFor(() => expect(controls).toHaveLength(2))
    expect(f.writes).toEqual([])
    settle[1]!('done')
    await vi.waitFor(() => expect(f.writes[0]).toBe('\x15'))
    finishSubmission(f, 'after ctrl+c')
    expect(f.pastes()).toEqual(['\x1b[200~after ctrl+c\x1b[201~'])

    // Cancelled with nothing held: it waits for the next message, not the next prompt.
    const g = fakePty()
    setSessionPromptReady(g.session, true)
    let runs = 0
    let again!: (outcome: PreparationOutcome) => void
    prepareAtFirstPrompt(g.session, () => {
      runs++
      return new Promise<PreparationOutcome>((resolve) => (again = resolve))
    })
    writeInputToSession(g.session, '\x03')
    again('again')
    await vi.waitFor(() => expect(getSessionInputSnapshot(g.session).activeKind).toBeNull())
    setSessionPromptReady(g.session, true)
    expect(runs).toBe(1)
    submitTextToSession(g.session, 'next')
    expect(runs).toBe(2)
    expect(getSessionInputSnapshot(g.session)).toMatchObject({ activeKind: 'preparation', queuedSubmissions: 1 })
  })

  it('runs a cancelled preparation before a message typed into the terminal, which follows it', async () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    let runs = 0
    const settle: Array<(outcome: PreparationOutcome) => void> = []
    prepareAtFirstPrompt(f.session, () => {
      runs++
      return new Promise<PreparationOutcome>((resolve) => settle.push(resolve))
    })
    writeInputToSession(f.session, '\x03')
    settle[0]!('again')
    await vi.waitFor(() => expect(getSessionInputSnapshot(f.session).activeKind).toBeNull())
    // The user types a message straight into the CLI's console: it must not reach
    // the CLI before the driver's work (its tools) is done.
    writeInputToSession(f.session, 'typed question')
    expect(runs).toBe(2)
    writeInputToSession(f.session, '\r')
    expect(f.writes).toEqual([])
    expect(getSessionInputSnapshot(f.session)).toMatchObject({ activeKind: 'preparation' })
    settle[1]!('done')
    await vi.waitFor(() => expect(f.writes).toEqual(['typed question', '\r']))
    expect(getSessionInputSnapshot(f.session).activeKind).toBeNull()
  })

  it('holds keys typed before the prompt returns after a cancelled preparation until it runs again', async () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    let runs = 0
    const settle: Array<(outcome: PreparationOutcome) => void> = []
    prepareAtFirstPrompt(f.session, () => {
      runs++
      return new Promise<PreparationOutcome>((resolve) => settle.push(resolve))
    })
    writeInputToSession(f.session, '\x03')
    setSessionPromptReady(f.session, false)
    settle[0]!('again')
    await vi.waitFor(() => expect(getSessionInputSnapshot(f.session).activeKind).toBeNull())
    writeInputToSession(f.session, 'k')
    expect(f.writes).toEqual([])
    expect(runs).toBe(1)
    setSessionPromptReady(f.session, true)
    expect(runs).toBe(2)
    settle[1]!('done')
    await vi.waitFor(() => expect(f.writes).toEqual(['k']))
  })

  it('ends a preparation on teardown and drops what it held when it reports no prompt', async () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    let control!: PreparationControl
    prepareAtFirstPrompt(f.session, (c) => {
      control = c
      return new Promise<PreparationOutcome>(() => {})
    })
    clearSessionInputState(f.session)
    expect(control.ended.aborted).toBe(true)

    const g = fakePty()
    setSessionPromptReady(g.session, true)
    let report!: (outcome: PreparationOutcome) => void
    prepareAtFirstPrompt(g.session, () => new Promise<PreparationOutcome>((resolve) => (report = resolve)))
    submitTextToSession(g.session, 'first message')
    writeInputToSession(g.session, 'k')
    report('drop')
    await vi.waitFor(() => expect(getSessionInputSnapshot(g.session).activeKind).toBeNull())
    vi.advanceTimersByTime(5000)
    expect(g.writes).toEqual([])
    expect(getSessionInputSnapshot(g.session).queuedSubmissions).toBe(0)
  })

  it('ignores split terminal replies without losing pasted or restored drafts', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    for (const chunk of ['\x1b[O', '\x1b[?', '1;2c', '\x1b[12;80R', '\x1b]7501;?', '\x07']) {
      writeInputToSession(f.session, chunk)
    }
    expect(getSessionInputSnapshot(f.session)).toMatchObject({ rawInputDirty: false, promptReady: true })
    writeInputToSession(f.session, '\x1b[20')
    writeInputToSession(f.session, '0~draft\ntext\x1b[201~')
    writeInputToSession(f.session, '\x1b[I')
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
    writeInputToSession(f.session, '\x15')
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(false)
    writeInputToSession(f.session, '\x1b[A')
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
  })

  it('serializes two submissions as separate clear/paste/Enter transactions', () => {
    const f = fakePty()
    submitTextToSession(f.session, 'first')
    submitTextToSession(f.session, 'second')

    finishSubmission(f, 'first')
    expect(f.writes).toEqual(['\x15', '\x1b[200~first\x1b[201~', '\r', '\x15'])
    finishSubmission(f, 'second')
    expect(f.pastes()).toEqual(['\x1b[200~first\x1b[201~', '\x1b[200~second\x1b[201~'])
  })

  it('buffers raw input until a semantic submission has finished', () => {
    const f = fakePty()
    submitTextToSession(f.session, 'message')
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    writeInputToSession(f.session, 'typed-later')
    expect(f.writes).not.toContain('typed-later')

    f.echo('message')
    vi.advanceTimersByTime(ECHO_QUIET_MS + POST_ENTER_SETTLE_MS)
    expect(f.writes.slice(-2)).toEqual(['\r', 'typed-later'])
    expect(getSessionInputSnapshot(f.session).rawInputDirty).toBe(true)
  })

  it('lets Ctrl+C bypass the transaction and cancel delayed/queued sends', () => {
    const f = fakePty()
    Object.assign(f.session.ws, { readyState: 1 })
    submitTextToSession(f.session, 'first', 'cancel-first')
    submitTextToSession(f.session, 'second', 'cancel-second')
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    f.echo('first')

    writeInputToSession(f.session, '\x03')
    vi.advanceTimersByTime(5000)

    expect(f.writes).not.toContain('\r')
    expect(f.pastes()).toEqual(['\x1b[200~first\x1b[201~'])
    expect(f.writes.at(-1)).toBe('\x03')
    const outcomes = vi
      .mocked(f.session.ws.send)
      .mock.calls.map(([raw]) => JSON.parse(String(raw)))
      .filter((frame) => frame.rejected || frame.committed)
    expect(outcomes).toEqual(
      expect.arrayContaining(
        ['cancel-first', 'cancel-second'].map((id) => expect.objectContaining({ id, rejected: true })),
      ),
    )
    expect(outcomes).toHaveLength(2)
    expect(getSessionInputSnapshot(f.session).queuedSubmissions).toBe(0)
  })

  it('keeps reload pending while console text survives detach and reattach', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    writeInputToSession(f.session, 'console-draft')
    ;(f.session as { detachedAt: Date | null }).detachedAt = new Date()
    notifySessionAttachmentChanged(f.session)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')

    vi.advanceTimersByTime(5000)
    ;(f.session as { detachedAt: Date | null }).detachedAt = null
    notifySessionAttachmentChanged(f.session)
    vi.advanceTimersByTime(5000)

    expect(f.pastes()).toHaveLength(0)
    expect(getSessionInputSnapshot(f.session)).toMatchObject({
      rawInputDirty: true,
      pendingMaintenance: ['reload-skills'],
    })

    writeInputToSession(f.session, '\r')
    setSessionPromptReady(f.session, true)
    vi.advanceTimersByTime(MAINTENANCE_QUIET_MS + CLEAR_SETTLE_MS)
    expect(f.pastes()).toEqual(['\x1b[200~/reload-skills\x1b[201~'])
  })

  it('does not start newly requested maintenance while the session is detached', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    ;(f.session as { detachedAt: Date | null }).detachedAt = new Date()
    notifySessionAttachmentChanged(f.session)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
    vi.advanceTimersByTime(5000)

    expect(f.writes).toHaveLength(0)
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual(['reload-skills'])

    ;(f.session as { detachedAt: Date | null }).detachedAt = null
    notifySessionAttachmentChanged(f.session)
    vi.advanceTimersByTime(CLEAR_SETTLE_MS)
    expect(f.pastes()).toEqual(['\x1b[200~/reload-skills\x1b[201~'])
  })

  it('reserves the prompt between an old client Ctrl+U and submitText frame', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    writeInputToSession(f.session, '\x15')
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')

    vi.advanceTimersByTime(50)
    submitTextToSession(f.session, 'user message')
    finishSubmission(f, 'user message')
    vi.advanceTimersByTime(5000)
    expect(f.pastes()).toEqual(['\x1b[200~user message\x1b[201~'])

    setSessionPromptReady(f.session, true)
    vi.advanceTimersByTime(MAINTENANCE_QUIET_MS + CLEAR_SETTLE_MS)
    expect(f.pastes()).toEqual(['\x1b[200~user message\x1b[201~', '\x1b[200~/reload-skills\x1b[201~'])
  })

  it('coalesces duplicate maintenance requests and preserves a newer revision', () => {
    const f = fakePty()
    setSessionPromptReady(f.session, true)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')
    vi.advanceTimersByTime(MAINTENANCE_QUIET_MS + CLEAR_SETTLE_MS)
    requestMaintenanceSubmission(f.session, 'reload-skills', '/reload-skills')

    f.echo('/reload-skills')
    vi.advanceTimersByTime(ECHO_QUIET_MS + POST_ENTER_SETTLE_MS)
    expect(f.pastes()).toHaveLength(1)
    expect(getSessionInputSnapshot(f.session).pendingMaintenance).toEqual(['reload-skills'])

    setSessionPromptReady(f.session, true)
    vi.advanceTimersByTime(MAINTENANCE_QUIET_MS + CLEAR_SETTLE_MS)
    expect(f.pastes()).toHaveLength(2)
  })
})
