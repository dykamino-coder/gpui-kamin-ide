import { afterEach, describe, expect, it, vi } from 'vitest'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import { inputActivity } from './input-activity'
import type { PtySession } from '../types/pty'

const coordinator = vi.hoisted(() => ({
  activeKind: null as 'user' | 'maintenance' | 'preparation' | null,
  panelOpen: false,
}))

vi.mock('./session-input-coordinator', () => ({
  getSessionInputSnapshot: () => ({
    rawInputDirty: false,
    activeKind: coordinator.activeKind,
    queuedSubmissions: 0,
  }),
  isTerminalResponseInput: () => false,
  sessionInputPanelOpen: () => coordinator.panelOpen,
  sessionInputAllowed: () => true,
  submitCoordinatedText: vi.fn(),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

function createFixture(opts: { busy?: () => boolean; abort?: () => boolean; holdsWhileBusy?: boolean } = {}) {
  vi.useFakeTimers()
  const frames: any[] = []
  const session = {
    id: 'parity-session',
    engine: 'antigravity',
    state: 'running',
    ws: { send: (frame: any) => frames.push(frame) },
  } as unknown as PtySession
  const acceptedCallbacks = new Map<string, () => void>()
  const mod: SubmissionTransport = {
    healthy: () => true,
    submit: vi.fn((_text, _fallback, id, accepted) => {
      if (id && accepted) acceptedCallbacks.set(id, accepted)
      return true
    }),
    arm: vi.fn(() => true),
    withdrawSubmission: vi.fn(() => false),
    holdsWhileBusy: opts.holdsWhileBusy ?? true,
  }
  const queue = new CliSubmissions(session, mod, opts.busy ?? (() => false), opts.abort ?? (() => false))
  return { queue, session, mod, frames, acceptedCallbacks }
}

afterEach(() => {
  coordinator.activeKind = null
  coordinator.panelOpen = false
  vi.useRealTimers()
})

describe('send, queue, and receipt parity across engines', () => {
  it('Defect 2: startup preparation panel reports startup wait, never native picker block, and drains once ready', () => {
    coordinator.activeKind = 'preparation'
    coordinator.panelOpen = true
    const f = createFixture()

    f.queue.submit('first', 'hello fresh agy')
    const waitFrame = f.frames.filter((frame) => frame.id === 'first').at(-1)
    expect(waitFrame).toMatchObject({
      id: 'first',
      state: 'queued',
      warning: 'Waiting for the CLI to finish starting up.',
    })
    expect(waitFrame.warning).not.toContain('native console picker')
    expect(f.mod.submit).not.toHaveBeenCalled()

    // Once startup preparation finishes and closes its /mcp panel, the queued message dispatches automatically.
    coordinator.activeKind = null
    coordinator.panelOpen = false
    inputActivity(f.session)
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
    expect(f.frames.filter((frame) => frame.id === 'first').at(-1)).toMatchObject({
      id: 'first',
      state: 'sending',
    })
    f.queue.close()
  })

  it('Defect 3: slash command dispatches in sending state and non-tracked commands commit immediately on acceptance', () => {
    const f = createFixture()
    f.queue.submit('cmd-usage', '/usage')

    const initial = f.frames.filter((frame) => frame.id === 'cmd-usage').at(-1)
    expect(initial).toMatchObject({ id: 'cmd-usage', state: 'sending' })

    f.acceptedCallbacks.get('cmd-usage')?.()
    const accepted = f.frames.filter((frame) => frame.id === 'cmd-usage').at(-1)
    expect(accepted).toMatchObject({ id: 'cmd-usage', state: 'fallback', committed: true })
    f.queue.close()
  })

  it('Defect 5: retire() separates queued (moved) and unconfirmed sending (returned) across settings restart', () => {
    let busy = false
    const f = createFixture({ busy: () => busy })

    f.queue.submit('in-flight', 'sent during restart')
    expect(f.frames.filter((frame) => frame.id === 'in-flight').at(-1)).toMatchObject({
      id: 'in-flight',
      state: 'sending',
    })

    busy = true
    f.queue.submit('waiting', 'queued behind it')
    expect(f.frames.filter((frame) => frame.id === 'waiting').at(-1)).toMatchObject({
      id: 'waiting',
      state: 'queued',
    })

    const carried = f.queue.retire()
    expect(carried.moved.map((item) => item.id)).toEqual(['waiting'])
    expect(carried.returned.map((item) => item.id)).toEqual(['in-flight'])
  })

  it('Defect 6: slash commands offer interrupt, which prioritizes /compact ahead of earlier queued items', () => {
    let busy = true
    const abort = vi.fn(() => busy)
    const f = createFixture({ busy: () => busy, abort })

    f.queue.submit('m1', 'earlier queued message')
    f.queue.submit('c1', '/compact')

    // Slash commands cannot steer: the receipt must not offer Send now.
    expect(f.frames.filter((frame) => frame.id === 'c1').at(-1).actions).toEqual(['cancel', 'interrupt'])
    f.queue.action('c1', 'push')
    expect(f.frames.filter((frame) => frame.id === 'c1').at(-1)).toMatchObject({
      id: 'c1',
      state: 'queued',
      actions: ['cancel', 'interrupt'],
    })
    expect(f.mod.submit).not.toHaveBeenCalled()
    expect(abort).not.toHaveBeenCalled()

    // Interrupt and send aborts the turn, updates status, and promotes /compact ahead of m1.
    f.queue.action('c1', 'interrupt')
    expect(abort).toHaveBeenCalledTimes(1)
    expect(f.frames.filter((frame) => frame.id === 'c1').at(-1)).toMatchObject({
      id: 'c1',
      state: 'queued',
      warning: 'Interrupting the current turn before delivering this message.',
    })

    // Once the interrupted turn ends, /compact dispatches first.
    busy = false
    inputActivity(f.session)
    expect(f.mod.submit).toHaveBeenCalledWith(
      '/compact',
      expect.any(Function),
      'c1',
      expect.any(Function),
      expect.any(Function),
      '/compact',
      expect.any(Function),
    )
    f.queue.close()
  })

  it('Defect 6: interrupt on queued /compact drains immediately if the turn already ended', () => {
    let busy = true
    const abort = vi.fn(() => false)
    const f = createFixture({ busy: () => busy, abort })

    f.queue.submit('c2', '/compact')
    busy = false
    f.queue.action('c2', 'interrupt')
    expect(f.mod.submit).toHaveBeenCalledTimes(1)
    expect(f.mod.submit).toHaveBeenCalledWith(
      '/compact',
      expect.any(Function),
      'c2',
      expect.any(Function),
      expect.any(Function),
      '/compact',
      expect.any(Function),
    )
    f.queue.close()
  })

  it('Review item 2: both Send now and Interrupt and send report console dialog ownership when a CLI dialog is open', () => {
    coordinator.panelOpen = true
    const abort = vi.fn(() => true)
    const f = createFixture({ busy: () => true, abort })

    f.queue.submit('blocked', 'hello while survey is open')
    f.queue.action('blocked', 'push')
    expect(f.frames.filter((frame) => frame.id === 'blocked').at(-1)).toMatchObject({
      id: 'blocked',
      state: 'queued',
      warning: 'The native console picker owns input; close it before sending.',
    })

    f.queue.action('blocked', 'interrupt')
    expect(abort).not.toHaveBeenCalled()
    expect(f.frames.filter((frame) => frame.id === 'blocked').at(-1)).toMatchObject({
      id: 'blocked',
      state: 'queued',
      warning: 'The native console picker owns input; close it before sending.',
    })
    f.queue.close()
  })
})
