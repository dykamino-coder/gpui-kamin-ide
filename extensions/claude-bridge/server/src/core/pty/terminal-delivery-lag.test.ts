// Messages on their way into a CLI that reads its input and paints its screen
// late, as on a loaded host. What Bridge writes waits in `typed` until the test
// lets the CLI read it: no time decides about a message, only what is shown.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { PtySession } from '../types/pty'
import { AGY_STEER_KEY, LateSteer } from './antigravity-late-steer'
import { CliSubmissions } from './cli-submissions'
import { inputActivity } from './input-activity'
import { reconcileSessionInputSurface, setSessionPromptReady } from './session-input-coordinator'
import { terminalDelivery, UNSEEN } from './terminal-delivery'
import type { InputSurface } from './terminal-input-screen'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send(frame: unknown): void }, frame: unknown) => ws.send(frame),
}))

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
})

type Receipt = { id: string; state: string; warning?: string; actions?: string[] }

function lateCli() {
  const frames: Receipt[] = []
  const typed: string[] = []
  const written: string[] = []
  const entered: string[] = []
  const listeners = new Set<() => void>()
  const output = new Set<() => void>()
  const cli = { composer: '', turn: false }
  let busy = false
  const screen = {
    current: { kind: 'composer', revision: 1, panel: 0, returned: 0, draft: '', complete: true } as InputSurface,
    pasteRow: undefined,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const show = (surface: Partial<InputSurface>) => {
    screen.current = { ...screen.current, revision: screen.current.revision + 1, ...surface }
    reconcileSessionInputSurface(session, screen.current)
    for (const listener of [...listeners, ...output]) listener()
    inputActivity(session)
  }
  const write = (data: string) => {
    typed.push(data)
    written.push(data)
    late.input(data)
  }
  const session = {
    id: 's',
    engine: 'antigravity',
    state: 'running',
    ws: { send: (frame: Receipt) => frames.push(frame) },
    jsonlWatcher: { readSince: () => true },
    pty: {
      write,
      onData: (listener: () => void) => {
        output.add(listener)
        return { dispose: () => output.delete(listener) }
      },
    },
  } as unknown as PtySession
  const late = new LateSteer(screen, (keys) => session.pty.write(keys))
  const repaint = vi.fn()
  const steering = { key: late.key, wait: () => undefined, takeBack: () => late.takeBack() }
  const queue: CliSubmissions = new CliSubmissions(
    session,
    terminalDelivery(
      session,
      undefined,
      { steering, repaint },
      { blocked: () => false, waiting: (why) => queue.waiting(why) },
    ),
    () => busy,
    () => true,
  )
  const enter = () => {
    entered.push(cli.composer)
    cli.composer = ''
  }
  /** The CLI reads what was typed and paints its composer. */
  const read = async () => {
    for (const data of typed.splice(0)) {
      if (data === '\x15') cli.composer = ''
      else if (data === '\r') enter()
      else if (data === AGY_STEER_KEY) {
        if (cli.turn) enter()
      } else cli.composer = data.slice(6, -6)
    }
    show({ kind: busy ? 'busy' : 'composer', draft: cli.composer, complete: true })
    await vi.advanceTimersByTimeAsync(100)
  }
  const stored = (text: string) =>
    queue.transcript([
      {
        uuid: `row-${text}`,
        type: 'user',
        timestamp: new Date().toISOString(),
        message: { role: 'user', content: text },
      },
    ] as unknown as JsonlEntry[])
  reconcileSessionInputSurface(session, screen.current)
  setSessionPromptReady(session, true)
  return {
    ...{ queue, frames, written, entered, cli, show, read, stored, repaint },
    /** What Bridge knows of the turn: its hooks. */
    turn: (running: boolean) => {
      busy = running
      late.turn(running)
      inputActivity(session)
    },
    last: (id: string) => frames.findLast((frame) => frame.id === id)!,
  }
}
const paste = (text: string) => `\x1b[200~${text}\x1b[201~`

it('waits for each text to be shown, however late, and wipes none', async () => {
  const h = lateCli()
  h.queue.submit('a', 'first')
  h.queue.submit('b', 'second')
  await vi.advanceTimersByTimeAsync(120_000)
  expect(h.written).toEqual(['\x15', paste('first')])
  expect(h.last('a')).toMatchObject({ state: 'sending', warning: UNSEEN, actions: ['cancel'] })
  expect(h.repaint).toHaveBeenCalled()
  // Bounded: 2, 4, 8, 16 and then every 30 seconds.
  expect(h.repaint.mock.calls.length).toBeLessThan(10)

  for (const [id, text] of [
    ['a', 'first'],
    ['b', 'second'],
  ] as const) {
    await vi.advanceTimersByTimeAsync(60)
    await h.read()
    await h.read()
    expect(h.entered.at(-1)).toBe(text)
    h.stored(text)
    expect(h.last(id)).toMatchObject({ state: 'read' })
    expect(h.last(id).warning).toBeUndefined()
    await vi.advanceTimersByTimeAsync(200)
  }
  expect(h.entered).toEqual(['first', 'second'])
})

it('sends a message as the next turn when the turn ends between its paste and the key', async () => {
  const h = lateCli()
  h.cli.turn = true
  h.turn(true)
  h.queue.submit('late', 'one more thing')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(h.written).toEqual(['\x15', paste('one more thing')])
  // The text shows, the turn is over, its Stop hook is still on the way.
  h.cli.turn = false
  await h.read()
  expect(h.written.at(-1)).toBe(AGY_STEER_KEY)
  await h.read()
  expect(h.entered).toEqual([])
  h.turn(false)
  await h.read()
  await vi.advanceTimersByTimeAsync(200)
  await h.read()
  expect(h.entered).toEqual(['one more thing'])
})

it('presses Enter when the turn is known to be over by the time the text shows', async () => {
  const h = lateCli()
  h.cli.turn = true
  h.turn(true)
  h.queue.submit('late', 'one more thing')
  await vi.advanceTimersByTimeAsync(2_500)
  h.cli.turn = false
  h.turn(false)
  await h.read()
  await vi.advanceTimersByTimeAsync(100)
  await h.read()
  expect(h.written).toEqual(['\x15', paste('one more thing'), '\r'])
  expect(h.entered).toEqual(['one more thing'])
})

it('types nothing over a steered text while the screen does not show what became of it', async () => {
  const h = lateCli()
  h.cli.turn = true
  h.turn(true)
  h.queue.submit('left', 'left behind')
  await vi.advanceTimersByTimeAsync(60)
  h.cli.turn = false
  await h.read()
  h.show({ kind: 'unknown', complete: false })
  h.turn(false)
  h.queue.submit('next', 'the next one')
  const before = h.written.length
  await vi.advanceTimersByTimeAsync(60_000)
  h.show({ kind: 'unknown', complete: false })
  expect(h.written).toHaveLength(before)
  expect(h.last('left')).toMatchObject({ state: 'sending', warning: expect.stringContaining('whether it took') })
  // The composer is back with the text in it: it goes, and only then the next one.
  await h.read()
  await vi.advanceTimersByTimeAsync(200)
  await h.read()
  h.stored('left behind')
  expect(h.last('left')).toMatchObject({ state: 'read' })
  expect(h.last('left').warning).toBeUndefined()
  await vi.advanceTimersByTimeAsync(200)
  await h.read()
  await h.read()
  expect(h.entered).toEqual(['left behind', 'the next one'])
})

it('gives back a message cancelled on its way and goes on with the next', async () => {
  const h = lateCli()
  h.queue.submit('a', 'first')
  h.queue.submit('b', 'second')
  await vi.advanceTimersByTimeAsync(5_000)
  expect(h.queue.action('a', 'cancel')).toBeUndefined()
  expect(h.last('a')).toMatchObject({ state: 'cancelled' })
  await vi.advanceTimersByTimeAsync(200)
  await h.read()
  await h.read()
  expect(h.entered).toEqual(['second'])
})
