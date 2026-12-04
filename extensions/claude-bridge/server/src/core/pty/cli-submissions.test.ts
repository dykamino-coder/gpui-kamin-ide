import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions } from './cli-submissions'
import type { SubmissionTransport } from './cli-submissions'
import type { PtySession } from './types'
import {
  cancelTerminalCommand,
  driverSettles,
  driverNavigation,
  terminalCommandProgress,
  refuseTerminalCommand,
  settleTerminalCommand,
} from './terminal-command-receipts'
import { closeTerminalCommands, replayTerminalCommandReceipts } from './terminal-command-receipts'
import { engineDrivers } from './engine-drivers'
import { terminalDelivery } from './terminal-delivery'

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

function fixture(busy = true) {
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
    arm: vi.fn((_: string, accepted: () => void) => {
      armed.push(accepted)
      return true
    }),
  } as unknown as SubmissionTransport
  const session = { id: 's', state: 'running', ws: { send: (f: any) => frames.push(f) } } as unknown as PtySession
  const abort = vi.fn(() => true)
  const queue = new CliSubmissions(session, mod, () => busy, abort)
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
  it.each(
    engineDrivers()
      .filter((driver) => driver.terminalCommands?.compact)
      .map((driver) => driver.id),
  )('%s retains the pre-Enter owner through delivery and publishes one final receipt', (engine) => {
    const f = fixture(false)
    f.queue.close()
    f.session.engine = engine
    const boundary = { kind: 'composer' as const, revision: 2, panel: 0, returned: 0, draft: '' }
    deliver.mockImplementation((_session, _text, written) => written?.(true, boundary))
    const delivered = vi.fn()
    driverSettles(f.session, delivered)
    const queue = new CliSubmissions(f.session, terminalDelivery(f.session), () => false, f.abort)
    queue.submit('owner', '/compact')
    expect(delivered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'owner', inputBoundary: boundary }))
    expect(settleTerminalCommand(f.session, 'compact', '', Date.now(), 'owner')).toBe(true)
    expect(settleTerminalCommand(f.session, 'compact', '', Date.now(), 'owner')).toBe(false)
    expect(f.frames.filter((row) => row.id === 'owner' && row.committed)).toHaveLength(1)
    f.frames.length = 0
    queue.replay()
    replayTerminalCommandReceipts(f.session)
    expect(f.frames.filter((row) => row.id === 'owner')).toEqual([
      expect.objectContaining({ committed: true, snapshot: true }),
    ])
    queue.close()
  })
  it.each(['idle', 'read', 'chat-picker', 'native-queue'] as const)(
    'invalidates console arrow edits only when a native message can be reordered: %s',
    (state) => {
      const f = fixture(state === 'read' || state === 'native-queue')
      if (state === 'chat-picker') {
        f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
          accepted?.()
          return true
        })
        f.queue.submit('picker', '/rewind')
      } else if (state !== 'idle') {
        f.queue.submit('message', 'hello')
        f.armed[0]!()
        if (state === 'read') f.queue.transcript([prompt('hello', 'native-message')])
      }
      f.queue.rawInput('\x1b[A\r')
      expect(f.frames.some((frame) => frame.capable === false)).toBe(state === 'native-queue')
      f.queue.close()
    },
  )

  it('retains root navigation ownership while admitting text and refusing another navigation after reload', () => {
    const f = fixture(false)
    f.session.engine = 'antigravity'
    let owner = false
    const deliveredText = vi.fn()
    driverNavigation(f.session, () => (owner ? 'Навигация занята' : undefined), deliveredText)
    driverSettles(f.session, () => {
      owner = true
    })
    f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
      accepted?.()
      return true
    })
    f.queue.submit('root', '/rewind')
    terminalCommandProgress(f.session, 'root', 'Проверяем результат перемотки', true)
    f.queue.replay()
    f.queue.submit('other-client', '/resume')
    expect(f.frames.at(-1)).toMatchObject({ id: 'other-client', rejected: true, warning: 'Навигация занята' })
    f.queue.submit('text', 'new conversation text')
    expect(deliveredText).toHaveBeenCalledOnce()
    expect(f.mod.submit).toHaveBeenCalledTimes(2)
    f.queue.replay()
    expect(f.frames.filter((row) => row.id === 'root').at(-1)).toMatchObject({
      snapshot: true,
      warning: 'Проверяем результат перемотки',
    })
    expect(settleTerminalCommand(f.session, 'rewind', '', Date.now(), 'root')).toBe(true)
    owner = false
    f.queue.transcript([prompt('new conversation text', 'new-conversation-first-text')])
    f.queue.submit('next', '/rewind')
    expect(f.mod.submit).toHaveBeenCalledTimes(3)
    f.queue.close()
  })

  it.each(['commit', 'refusal'] as const)(
    'retries a queue-owned %s after socket publication fails without a second final outcome',
    (result) => {
      const f = fixture(false)
      driverSettles(f.session)
      f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
        accepted?.()
        return true
      })
      f.queue.submit('command', '/compact')
      const send = f.session.ws!.send
      f.session.ws!.send = () => {
        throw new Error('socket publication interrupted')
      }
      const complete = () =>
        result === 'commit'
          ? settleTerminalCommand(f.session, 'compact', '')
          : refuseTerminalCommand(f.session, 'compact', 'CLI did not confirm')
      expect(complete).toThrow('socket publication interrupted')
      f.session.ws!.send = send
      settleTerminalCommand(f.session, 'compact', '')
      f.frames.length = 0
      f.queue.replay()
      replayTerminalCommandReceipts(f.session)
      expect(f.frames.filter((row) => row.id === 'command')).toEqual([
        expect.objectContaining(
          result === 'commit' ? { committed: true, snapshot: true } : { rejected: true, snapshot: true },
        ),
      ])
      f.queue.close()
    },
  )

  it('prioritizes an immediate clarification while preserving the ordinary next turn', () => {
    const f = fixture()
    const steer = vi.fn((_text, accepted) => {
      accepted()
      return true
    })
    Object.assign(f.mod, { holdsWhileBusy: true, steer })
    f.queue.submit('next', 'next turn')
    f.queue.submit('urgent', 'skip the next tool')
    expect(steer).not.toHaveBeenCalled()
    f.queue.action('urgent', 'steer')
    f.queue.action('urgent', 'steer')
    expect(steer).toHaveBeenCalledExactlyOnceWith('skip the next tool', expect.any(Function), expect.any(Function))
    expect(f.mod.submit).not.toHaveBeenCalled()
    expect(f.mod.arm).not.toHaveBeenCalled()
    expect(f.frames.filter((frame) => frame.id === 'urgent').at(-1)?.state).toBe('sending')
    f.queue.transcript([prompt('skip the next tool', 'native-urgent')])
    expect(f.frames.filter((frame) => frame.id === 'urgent').at(-1)).toMatchObject({
      state: 'read',
      uuid: 'native-urgent',
    })
    expect(f.frames.filter((frame) => frame.id === 'next').at(-1)?.state).toBe('queued')
    f.queue.close()
  })
  it.each(['dialog', 'draft', 'transaction', 'slash', 'unsupported'] as const)(
    'holds immediate clarification when blocked by %s, without losing cancellation',
    (guard) => {
      const f = fixture()
      const steer = vi.fn(() => true)
      Object.assign(f.mod, {
        holdsWhileBusy: true,
        steer,
        steerWait: () => (guard === 'dialog' ? 'Waiting for dialog' : undefined),
      })
      if (guard === 'draft') input.rawInputDirty = true
      if (guard === 'transaction') input.activeKind = 'user'
      if (guard === 'unsupported') Object.assign(f.mod, { steer: undefined })
      f.queue.submit('held', guard === 'slash' ? '/compact' : 'clarify')
      f.queue.action('held', 'steer')
      vi.advanceTimersByTime(500)
      expect(steer).not.toHaveBeenCalled()
      expect(f.mod.submit).not.toHaveBeenCalled()
      expect(f.frames.filter((frame) => frame.id === 'held').at(-1)?.state).toBe('queued')
      f.queue.action('held', 'cancel')
      expect(f.frames.filter((frame) => frame.id === 'held').at(-1)?.state).toBe('cancelled')
      f.queue.close()
    },
  )
  it.each(
    [32, 255, 256, 257].flatMap((count) =>
      ['committed', 'rejected', 'cancelled'].map((outcome) => ({ count, outcome })),
    ),
  )('replays one queue-owned final outcome within the same retention window: %j', ({ count, outcome }) => {
    const f = fixture(false)
    f.session.engine = 'antigravity'
    driverSettles(f.session)
    f.mod.submit = vi.fn((_text, _fallback, _id, accepted) => {
      accepted?.()
      return true
    })
    f.queue.submit('first', '/compact')
    if (outcome === 'committed') settleTerminalCommand(f.session, 'compact', '')
    else if (outcome === 'cancelled') cancelTerminalCommand(f.session, 'compact')
    else refuseTerminalCommand(f.session, 'compact', 'Nothing to compact yet')
    for (let i = 0; i < count; i++) {
      f.queue.submit(`later-${i}`, '/rewind')
      expect(settleTerminalCommand(f.session, 'rewind', '')).toBe(true)
    }
    f.frames.length = 0
    f.queue.replay()
    replayTerminalCommandReceipts(f.session)
    const receipts = f.frames.filter((frame) => frame.id)
    expect(receipts).toHaveLength(Math.min(256, count + 1))
    expect(new Set(receipts.map((frame) => frame.id)).size).toBe(receipts.length)
    expect(receipts.every((frame) => frame.snapshot && (frame.committed || frame.state === 'cancelled'))).toBe(true)
    expect(receipts.filter((frame) => frame.id === 'first')).toHaveLength(count < 256 ? 1 : 0)
    f.queue.close()
  })
  it.each(
    engineDrivers().flatMap((driver) =>
      Object.entries(driver.terminalCommands ?? {}).flatMap(([command, source]) =>
        (['mod', 'fallback', 'arm'] as const).flatMap((route) =>
          (['committed', 'rejected', 'cancelled', 'closed'] as const).map(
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
    f.queue.submit('command', `/${command}`)
    if (route === 'arm') f.armed[0]!()
    if (outcome === 'committed') expect(settleTerminalCommand(f.session, source, '')).toBe(true)
    if (outcome === 'rejected') expect(refuseTerminalCommand(f.session, source, 'CLI refused')).toBe(true)
    if (outcome === 'cancelled') expect(cancelTerminalCommand(f.session, source)).toBe(true)
    f.queue.close()
    closeTerminalCommands(f.session)
    // Exit cleanup and late transport callbacks must not produce another outcome.
    f.queue.close()
    vi.mocked(f.mod.submit).mock.calls[0]?.[3]?.()
    f.armed.forEach((accepted) => accepted())
    expect(settleTerminalCommand(f.session, source, '')).toBe(false)
    expect(refuseTerminalCommand(f.session, source, 'Late refusal')).toBe(false)
    expect(cancelTerminalCommand(f.session, source)).toBe(false)
    const receipts = f.frames.filter(
      (frame) => frame.id === 'command' && (frame.committed || frame.state === 'cancelled'),
    )
    expect(receipts).toEqual([
      expect.objectContaining(
        outcome === 'committed'
          ? { committed: true }
          : outcome === 'cancelled'
            ? { state: 'cancelled' }
            : { rejected: true },
      ),
    ])
    if (outcome === 'cancelled') {
      expect(receipts[0].committed).toBeUndefined()
      expect(receipts[0].rejected).toBeUndefined()
    }
  })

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
      expect(f.frames.filter((frame) => frame.id === id && (frame.committed || frame.rejected))).toEqual([
        expect.objectContaining({ rejected: true, warning: expect.any(String) }),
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
        )
      if (busy) expect(deliver).toHaveBeenCalledWith(expect.anything(), engine, expect.any(Function))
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
    expect(deliver).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'send now', expect.any(Function))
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
