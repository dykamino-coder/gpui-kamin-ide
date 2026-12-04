import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions } from './cli-submissions'
import type { SubmissionTransport } from './cli-submissions'
import type { PtySession } from './types'
import { driverSettles, refuseTerminalCommand, settleTerminalCommand } from './terminal-command-receipts'
import { closeTerminalCommands } from './terminal-command-receipts'
import { engineDrivers } from './engine-drivers'

const input = vi.hoisted(() => ({
  rawInputDirty: false,
  activeKind: null as 'user' | 'maintenance' | null,
  queuedSubmissions: 0,
  pendingMaintenance: [],
}))
const deliver = vi.hoisted(() => vi.fn())
vi.mock('./session-input-coordinator', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => input,
  submitCoordinatedText: deliver,
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function fixture(busy = true, dialogEpoch: () => string | undefined = () => undefined) {
  vi.useFakeTimers()
  input.rawInputDirty = false
  input.activeKind = null
  input.queuedSubmissions = 0
  deliver.mockReset().mockImplementation((_session, _text, written) => written?.(true))
  const frames: any[] = [],
    armed: (() => void)[] = []
  const mod = {
    healthy: () => true,
    submit: vi.fn(() => true),
    withdrawSubmission: vi.fn(() => false),
    arm: vi.fn((_: string, accepted: () => void) => {
      armed.push(accepted)
      return true
    }),
  } as unknown as SubmissionTransport
  const session = { id: 's', state: 'running', ws: { send: (f: any) => frames.push(f) } } as unknown as PtySession
  const abort = vi.fn(() => true)
  const queue = new CliSubmissions(session, mod, () => busy, abort, dialogEpoch)
  return { queue, mod, frames, armed, abort, session }
}
/** A stored prompt row as CLI 2.1.322 writes it. */
function prompt(content: unknown, uuid: string, extra: object = {}) {
  return {
    type: 'user',
    uuid,
    timestamp: new Date().toISOString(),
    message: { role: 'user', content },
    ...extra,
  } as any
}
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('hybrid message receipts', () => {
  it.each(['claude', 'codex', 'antigravity'])(
    'keeps a dismissed %s receipt closed across replay, duplicate ID and late callbacks',
    (engine) => {
      const f = fixture(false)
      Object.assign(f.session, { engine })
      f.queue.submit('dismiss-me', 'original message')
      f.queue.uncertain('dismiss-me')
      expect(f.frames.at(-1).state).toBe('uncertain')
      f.queue.action('dismiss-me', 'dismiss')
      expect(f.frames.at(-1)).toMatchObject({ id: 'dismiss-me', state: 'cancelled', committed: true })
      f.frames.length = 0
      f.queue.replay() // reconnect / a second attached client
      f.queue.action('dismiss-me', 'dismiss') // duplicate user decision
      f.queue.submit('dismiss-me', 'must not resend')
      f.queue.transcript([prompt('original message', 'late-native-row')])
      f.queue.uncertain('dismiss-me')
      expect(f.frames.every((frame) => frame.state === 'cancelled' && frame.committed)).toBe(true)
      expect(f.mod.submit).toHaveBeenCalledOnce()
      expect(f.queue.pending()).toBe(false)
    },
  )
  it('keeps the same ID queued across a dialog discovered after arm, then reads it once', () => {
    let epoch: string | undefined
    const f = fixture(false, () => epoch)
    Object.assign(f.mod, {
      holdsWhileBusy: true,
      promptWait: () => (epoch ? 'CLI is waiting for your action.' : undefined),
    })
    f.queue.submit('same-id', 'original question')
    epoch = 'permission-1'
    vi.mocked(f.mod.submit).mock.calls[0]![6]!()
    vi.advanceTimersByTime(187_000)
    expect(f.frames.findLast((frame) => frame.id === 'same-id')).toMatchObject({
      state: 'queued',
      dialogEpoch: 'permission-1',
    })
    expect(f.frames.some((frame) => frame.state === 'uncertain')).toBe(false)
    expect(f.mod.submit).toHaveBeenCalledOnce()
    expect(deliver).not.toHaveBeenCalled()
    // A second client repeats the ID while the original question is held.
    f.queue.submit('same-id', 'a duplicate must not replace it')
    epoch = undefined
    vi.advanceTimersByTime(100)
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
    expect(vi.mocked(f.mod.submit).mock.calls[1]![0]).toBe('original question')
    f.queue.transcript([prompt('original question', 'native-row')])
    expect(f.frames.findLast((frame) => frame.id === 'same-id')).toMatchObject({
      state: 'read',
      uuid: 'native-row',
    })
    vi.advanceTimersByTime(31_000)
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
  })

  it('delivers once when the first heartbeat arrives during startup grace', () => {
    const f = fixture(false)
    Object.assign(f.mod, { holdsWhileBusy: true })
    f.mod.healthy = vi.fn(() => false)
    f.queue.submit('first', 'hello')
    vi.advanceTimersByTime(10_000)
    expect(f.mod.submit).not.toHaveBeenCalled()
    f.mod.healthy = () => true
    vi.advanceTimersByTime(100)
    expect(f.mod.submit).toHaveBeenCalledOnce()
    expect(deliver).not.toHaveBeenCalled()
  })

  it('keeps confirmed wait progress beyond the original handoff deadline', () => {
    const f = fixture(false)
    let progress = Date.now()
    f.mod.progressAt = () => progress
    f.queue.submit('first', 'hello')
    for (let seconds = 0; seconds < 60; seconds++) {
      progress = Date.now()
      vi.advanceTimersByTime(1000)
    }
    expect(f.frames.some((frame) => frame.state === 'uncertain')).toBe(false)
    vi.advanceTimersByTime(31_100)
    expect(f.frames.filter((frame) => frame.id === 'first' && frame.state === 'uncertain')).toHaveLength(1)
  })

  it('consumes prepared context once when native read precedes ack', () => {
    const f = fixture(false)
    const consumed = vi.fn()
    f.queue.submit('first', 'hello', 'hello', () => ({ text: 'history\nhello', accepted: consumed }))
    f.queue.transcript([prompt('history\nhello', 'row-first')])
    expect(consumed).toHaveBeenCalledOnce()
    vi.mocked(f.mod.submit).mock.calls[0]![3]!()
    expect(consumed).toHaveBeenCalledOnce()
  })

  it('ignores an old negative outcome after the next ID starts delivery', () => {
    const f = fixture(false)
    f.queue.submit('first', 'hello')
    f.queue.submit('second', 'next')
    f.queue.transcript([prompt('hello', 'row-first')])
    vi.advanceTimersByTime(100)
    f.queue.uncertain('first')
    expect(f.frames.some((frame) => frame.id === 'second' && frame.state === 'uncertain')).toBe(false)
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
  })

  it('passes only the current user input as routing evidence alongside prepared history', () => {
    const f = fixture(false)
    f.queue.submit('first', 'continue', 'continue', () => ({
      text: 'history mentions @file\ncontinue',
      accepted: vi.fn(),
    }))
    expect(vi.mocked(f.mod.submit).mock.calls[0]?.[5]).toBe('continue')
    expect(vi.mocked(f.mod.submit).mock.calls[0]?.[0]).toContain('@file')
  })

  it('bounds an unacknowledged hand-off even while the transport stays healthy', () => {
    const f = fixture(false)
    f.queue.submit('unconfirmed', 'a question whose turn never starts')
    f.queue.submit('next', 'the following question')
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
    expect(f.frames.at(-1)).toMatchObject({ id: 'next', state: 'queued' })

    // Transport liveness does not prove progress of this individual send.
    vi.advanceTimersByTime(187_000)
    expect(f.frames.filter((frame) => frame.id === 'unconfirmed' && frame.state === 'uncertain')).toHaveLength(1)
  })

  it.each(
    engineDrivers().flatMap((driver) =>
      Object.entries(driver.terminalCommands ?? {}).flatMap(([command, source]) =>
        (['mod', 'fallback', 'arm'] as const).flatMap((route) =>
          (['committed', 'rejected', 'closed'] as const).map(
            (outcome) => [driver.id, command, source, route, outcome] as const,
          ),
        ),
      ),
    ),
  )('%s /%s (%s) via %s stays %s after PTY loss', (engine, command, source, route, outcome) => {
    const f = fixture(route === 'arm')
    f.session.engine = engine
    driverSettles(f.session)
    f.mod.submit = vi.fn((_text, fallback, _id, accepted) => {
      if (route === 'fallback') fallback()
      else accepted?.()
      return true
    })
    const needsArgument = engineDrivers()
      .find((driver) => driver.id === engine)
      ?.terminalCommandRequiresArgument?.includes(command)
    f.queue.submit('command', `/${command}${needsArgument ? ' old chat' : ''}`)
    if (route === 'arm') f.armed[0]!()
    if (outcome === 'committed') expect(settleTerminalCommand(f.session, source, '')).toBe(true)
    if (outcome === 'rejected') expect(refuseTerminalCommand(f.session, source, 'CLI refused')).toBe(true)
    f.queue.close()
    closeTerminalCommands(f.session)
    // Exit cleanup and late transport callbacks must not produce another outcome.
    f.queue.close()
    vi.mocked(f.mod.submit).mock.calls[0]?.[3]?.()
    f.armed.forEach((accepted) => accepted())
    expect(settleTerminalCommand(f.session, source, '')).toBe(false)
    expect(refuseTerminalCommand(f.session, source, 'Late refusal')).toBe(false)
    const receipts = f.frames.filter(
      (frame) => frame.id === 'command' && (frame.committed || frame.rejected || frame.state === 'uncertain'),
    )
    expect(receipts).toEqual([
      expect.objectContaining(
        outcome === 'committed'
          ? { committed: true }
          : outcome === 'closed'
            ? { state: 'uncertain' }
            : { rejected: true },
      ),
    ])
  })

  it.each(['mod', 'fallback', 'arm'] as const)(
    'bare /resume via %s finishes once without a SessionStart hook',
    (route) => {
      const f = fixture(route === 'arm')
      f.session.engine = 'claude'
      driverSettles(f.session)
      f.mod.submit = vi.fn((_text, fallback, _id, accepted) => {
        if (route === 'fallback') fallback()
        else accepted?.()
        return true
      })
      f.queue.submit('picker', '/resume')
      if (route === 'arm') f.armed[0]!()
      vi.advanceTimersByTime(61000)
      expect(settleTerminalCommand(f.session, 'resume', '')).toBe(false)
      f.queue.close()
      closeTerminalCommands(f.session)
      f.armed.forEach((accepted) => accepted())
      expect(f.frames.filter((frame) => frame.id === 'picker' && (frame.committed || frame.rejected))).toEqual([
        expect.objectContaining({ committed: true }),
      ])
    },
  )

  it.each(['mod', 'fallback', 'arm'] as const)('PTY loss closes active and queued %s deliveries once', (route) => {
    const f = fixture(route === 'arm')
    if (route === 'fallback')
      f.mod.submit = vi.fn((_text, fallback) => {
        fallback()
        return false
      })
    deliver.mockImplementation(() => {})
    f.queue.submit('active', 'active')
    f.queue.submit('queued', 'queued')
    const writes = vi.mocked(f.mod.submit).mock.calls.length
    f.queue.close()
    f.queue.close()
    f.armed.forEach((accepted) => accepted())
    vi.advanceTimersByTime(1000)
    for (const id of ['active', 'queued'])
      expect(
        f.frames.filter(
          (frame) => frame.id === id && (frame.committed || frame.rejected || frame.state === 'uncertain'),
        ),
      ).toEqual([
        expect.objectContaining({
          ...(id === 'queued' ? { rejected: true } : { state: 'uncertain' }),
          warning: expect.any(String),
        }),
      ])
    expect(f.mod.submit).toHaveBeenCalledTimes(writes)
  })
  it.each(['mod', 'fallback', 'arm'] as const)(
    'rev59-3: %s has one outcome, keeps command ownership and wakes the next item',
    (route) => {
      for (const outcome of ['accepted', 'dropped', 'refused'] as const) {
        const f = fixture(route === 'arm')
        driverSettles(f.session)
        const consumed = vi.fn()
        if (route === 'mod')
          f.mod.submit = vi.fn((_text, _fallback, _id, accepted, dropped) => {
            if (outcome === 'dropped') dropped?.()
            else accepted?.()
            return true
          })
        if (route === 'fallback')
          f.mod.submit = vi.fn((_text, fallback) => {
            fallback()
            return false
          })
        if (route !== 'mod') deliver.mockImplementation((_session, _text, written) => written?.(outcome !== 'dropped'))
        f.queue.submit('first', '/compact', '/compact', () => ({
          text: '/compact',
          accepted: consumed,
        }))
        if (route === 'arm') f.armed[0]!()
        f.queue.submit('next', '/compact')
        if (outcome !== 'dropped') {
          vi.advanceTimersByTime(200)
          expect(f.frames.filter((frame) => frame.id === 'next' && frame.state !== 'queued')).toHaveLength(0)
          if (outcome === 'accepted') expect(settleTerminalCommand(f.session, 'compact', '')).toBe(true)
          else expect(refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet')).toBe(true)
          expect(settleTerminalCommand(f.session, 'compact', '')).toBe(false)
        }
        const receipts = f.frames.filter((frame) => frame.id === 'first' && (frame.committed || frame.rejected))
        expect(receipts).toHaveLength(1)
        expect(receipts[0]).toMatchObject(
          outcome === 'accepted' ? { committed: true } : { rejected: true, warning: expect.any(String) },
        )
        expect(consumed).toHaveBeenCalledTimes(outcome === 'dropped' ? 0 : 1)
        vi.advanceTimersByTime(100)
        expect(f.frames.some((frame) => frame.id === 'next' && frame.state !== 'queued')).toBe(true)
        f.queue.retire()
        vi.clearAllTimers()
      }
    },
  )

  it('rev59-4: oversized prepared history refuses one item and wakes the next', () => {
    const f = fixture(false)
    const consumed = vi.fn()
    f.queue.submit('large', 'hi', 'hi', () => ({ text: 'x'.repeat(131_073), accepted: consumed }))
    f.queue.submit('next', 'next')
    vi.advanceTimersByTime(100)
    expect(f.frames.filter((frame) => frame.id === 'large' && frame.rejected)).toHaveLength(1)
    expect(consumed).not.toHaveBeenCalled()
    expect(f.mod.submit).toHaveBeenCalledWith(
      'next',
      expect.any(Function),
      'next',
      expect.any(Function),
      expect.any(Function),
      'next',
      expect.any(Function),
    )
  })

  it('rev59-5: a namespaced slash command never waits for a model prompt receipt', () => {
    const f = fixture(false)
    Object.assign(f.mod, { holdsWhileBusy: true })
    f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
      accepted?.()
      return true
    })
    f.queue.submit('command', '/plugin:skill argument')
    expect(f.frames.filter((frame) => frame.id === 'command').at(-1)?.state).toBe('fallback')
    vi.advanceTimersByTime(6000)
    expect(f.frames.filter((frame) => frame.id === 'command').some((frame) => frame.state === 'uncertain')).toBe(false)
  })
  it('REAL119: hands the CLI the text with hidden history, receipts keep what the user wrote', () => {
    const user = 'what did we decide?'
    const engine = `${user}\n\n<bridge-context>\n<conversation-history>\nUser: x\n</conversation-history>\n</bridge-context>`
    for (const busy of [false, true]) {
      const f = fixture(busy)
      f.queue.submit('handoff', engine, user)
      if (busy) f.armed[0]!()
      else
        expect(f.mod.submit).toHaveBeenCalledWith(
          engine,
          expect.any(Function),
          'handoff',
          expect.any(Function),
          expect.any(Function),
          user,
          expect.any(Function),
        )
      if (busy)
        expect(deliver).toHaveBeenCalledWith(
          expect.anything(),
          engine,
          expect.any(Function),
          undefined,
          expect.any(Function),
        )
      // The CLI stores the text it got: that row is still the read receipt.
      f.queue.transcript([prompt(engine, 'uuid-handoff')])
      expect(f.frames.filter((frame) => frame.id === 'handoff').map((frame) => frame.state)).toContain('read')
      expect(new Set(f.frames.filter((frame) => frame.id === 'handoff').map((frame) => frame.text))).toEqual(
        new Set([user]),
      )
      vi.useRealTimers()
    }
  })

  it('REAL119 engine switch: moves what the CLI never got, returns what it got, then stays silent', () => {
    const f = fixture()
    ;(f.mod as any).withdrawSubmission = vi.fn(() => true)
    f.queue.submit('running', 'first turn')
    f.armed[0]!() // the CLI queued it natively
    f.queue.submit('second', 'second line', 'second line')
    f.queue.submit('third', 'third line')
    vi.advanceTimersByTime(100) // `second` is armed now, the mod has not accepted it
    const before = f.frames.length
    const carried = f.queue.retire()
    expect(carried.moved.map((c) => [c.id, c.text])).toEqual([
      ['second', 'second line'],
      ['third', 'third line'],
    ])
    expect(carried.returned.map((c) => c.id)).toEqual(['running'])
    // A late acceptance, an exit marking items uncertain, a stored row: no receipt.
    f.armed.at(-1)!()
    f.queue.uncertain()
    f.queue.transcript([prompt('first turn', 'late-row')])
    vi.advanceTimersByTime(10_000)
    expect(f.frames.slice(before)).toEqual([])
    expect(deliver).toHaveBeenCalledTimes(1)
  })

  it('serializes identical native messages and associates each by ID and stored UUID', () => {
    const f = fixture()
    for (let i = 1; i <= 3; i++) f.queue.submit('id-' + i, 'same text')
    expect(f.armed).toHaveLength(1)
    for (let i = 1; i <= 3; i++) {
      f.armed[i - 1]!()
      vi.advanceTimersByTime(100)
      f.queue.transcript([prompt('same text', 'uuid-' + i)])
    }
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(f.frames.filter((f) => f.state === 'read').map((f) => [f.id, f.uuid])).toEqual([
      ['id-1', 'uuid-1'],
      ['id-2', 'uuid-2'],
      ['id-3', 'uuid-3'],
    ])
    f.queue.submit('id-1', 'same text')
    expect(deliver).toHaveBeenCalledTimes(3)
    expect(f.frames.at(-1).uuid).toBe('uuid-1')
  })
  it('preserves a dirty composer, permits cancellation, and never cancels after handoff', () => {
    const f = fixture()
    input.rawInputDirty = true
    f.queue.submit('cancel', 'keep draft')
    expect(f.frames.at(-1)).toMatchObject({ cancelable: true, warning: expect.stringContaining('draft') })
    f.queue.action('cancel', 'cancel')
    input.rawInputDirty = false
    vi.advanceTimersByTime(100)
    expect(f.armed).toHaveLength(0)
    f.queue.submit('native', 'send')
    f.armed[0]!()
    f.queue.action('native', 'cancel')
    expect(f.frames.at(-1)).toMatchObject({ state: 'native', cancelable: false })
    f.queue.action('native', 'interrupt')
    expect(f.abort).toHaveBeenCalledOnce()
    expect(f.mod.submit).not.toHaveBeenCalled()
  })
  it('uses submit while idle and replays receipts after reconnect', () => {
    const f = fixture(false)
    f.queue.submit('idle', 'Unicode 世界\nsecond line')
    expect(f.mod.submit).toHaveBeenCalledWith(
      'Unicode 世界\nsecond line',
      expect.any(Function),
      'idle',
      expect.any(Function),
      expect.any(Function),
      'Unicode 世界\nsecond line',
      expect.any(Function),
    )
    expect(deliver).not.toHaveBeenCalled()
    f.queue.transcript([prompt('Unicode 世界\nsecond line', 'stored')])
    f.frames.length = 0
    f.queue.replay()
    expect(f.frames).toEqual([expect.objectContaining({ id: 'idle', uuid: 'stored', state: 'read' })])
  })
  it('stops correlating after a manual queue edit rather than assigning the next receipt incorrectly', () => {
    const f = fixture()
    f.queue.submit('old', 'first')
    f.armed[0]!()
    f.queue.disableReceipts()
    f.queue.transcript([prompt('first', 'potentially-wrong-row')])
    expect(f.frames.some((f) => f.state === 'read')).toBe(false)
    expect(f.queue.submit('next', 'second')).toBe(false)
    expect(f.frames.at(-1)).toMatchObject({ capable: false })
  })
  it('keeps the receipt handshake through automatic terminal replies', () => {
    const f = fixture()
    f.queue.submit('pending', 'text')
    f.queue.rawInput('\x1b[O\x1b[?1;2c')
    expect(f.queue.capable).toBe(true)
    f.armed[0]!()
    f.queue.transcript([prompt('text', 'stored')])
    expect(f.frames.at(-1)).toMatchObject({ state: 'read', uuid: 'stored' })
  })
  it('stamps receipts with server time and lists the ids it still tracks', () => {
    const f = fixture()
    vi.setSystemTime(Date.parse('2026-11-10T10:00:00Z'))
    f.queue.submit('first', 'one')
    f.queue.submit('second', 'two')
    expect(f.frames.find((frame) => frame.id === 'first')).toMatchObject({
      createdAt: Date.parse('2026-11-10T10:00:00Z'),
    })
    expect(f.queue.ids()).toEqual(['first', 'second'])
  })
  it('explains an input wait and Send now retries immediately once it clears', () => {
    const f = fixture()
    input.activeKind = 'maintenance'
    f.queue.submit('waiting', 'send now')
    expect(f.frames.at(-1)).toMatchObject({ state: 'queued', warning: expect.stringContaining('input transaction') })
    const count = f.frames.length
    vi.advanceTimersByTime(500)
    expect(f.frames).toHaveLength(count) // A waiting item does not flood receipt traffic.
    input.activeKind = null
    f.queue.action('waiting', 'push')
    expect(f.armed).toHaveLength(1)
    f.armed[0]!()
    f.queue.action('waiting', 'push')
    f.queue.submit('waiting', 'send now')
    expect(deliver).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      'send now',
      expect.any(Function),
      undefined,
      expect.any(Function),
    )
  })
  it('explains a missing confirmation instead of leaving later items silently queued', () => {
    const f = fixture(false)
    f.queue.submit('first', 'awaiting CLI read')
    f.queue.submit('second', 'waiting')
    expect(f.frames.at(-1)).toMatchObject({
      id: 'second',
      state: 'queued',
      warning: expect.stringContaining('earlier message'),
    })
    f.queue.transcript([prompt('awaiting CLI read', 'stored')])
    f.queue.action('second', 'push')
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
  })
  it('reports an accepted submit without a stored row as unconfirmed once the CLI is idle again', () => {
    const f = fixture(false)
    f.queue.submit('lost', 'stored differently')
    f.queue.submit('next', 'waits behind it')
    const [, , , accepted] = vi.mocked(f.mod.submit).mock.calls[0] as unknown as [
      string,
      () => void,
      string,
      () => void,
    ]
    accepted()
    vi.advanceTimersByTime(4900)
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(300)
    expect(f.frames.find((frame) => frame.id === 'lost' && frame.state === 'uncertain')).toBeTruthy()
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
  })
})
