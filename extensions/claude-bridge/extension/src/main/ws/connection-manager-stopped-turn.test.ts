import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { manager } from './connection-test-manager'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function chat() {
  const { m, internal } = manager({ engine: 'claude' })
  const finished = vi.fn()
  internal.session.tabHooks.onSessionIdle = finished
  const say = (frame: object) => internal.session.dispatchMessage(frame)
  say({ type: 'session:created', sessionId: 's', engine: 'claude' })
  vi.advanceTimersByTime(120_000)
  const activity = (isWorking: boolean) => say({ type: 'session:activity', sessionId: 's', hookDriven: true, isWorking, promptReady: !isWorking })
  const turn = (stop?: () => void) => { activity(true); stop?.(); activity(false); vi.advanceTimersByTime(5_000) }
  return { m, say, turn, finished }
}

const row = (text: string, uuid: string) => ({ type: 'user', uuid, message: { role: 'user', content: [{ type: 'text', text }] } })
it.each([true, false])('a console status from an older server is no proof of a turn (mod %s)', cliMod => {
  const { say, finished } = chat()
  const report = (isWorking: boolean) => say({ type: 'session:activity', sessionId: 's',
    cliMod, hookDriven: true, isWorking, promptReady: !isWorking })
  const command = { type: 'system', uuid: 'cmd', subtype: 'local_command', content: '<command-name>/reload-skills</command-name>' }
  const read = (...entries: object[]) => say({ type: 'jsonl:entries', sessionId: 's', entries })
  // Some local commands leave no record, or write it only after the idle event.
  report(true)
  report(false)
  vi.advanceTimersByTime(5000)
  expect(finished).not.toHaveBeenCalled()
  report(true)
  read(command)
  report(true)
  report(false)
  vi.advanceTimersByTime(5000)
  expect(finished).not.toHaveBeenCalled()
  report(true)
  read({ ...command, uuid: 'again' }, row('Hello', 'real'))
  report(false)
  vi.advanceTimersByTime(5000)
  expect(finished).toHaveBeenCalledOnce()
})

const STOPPED = row('[Request interrupted by user]', 'stop')
const NEXT = row('And now this', 'next')

it.each([['one batch', [[STOPPED, NEXT]]], ['two batches', [[STOPPED], [NEXT]]]])(
  'the turn of a message that waited for the stop is finished, its rows in %s', (_what, batches) => {
    const { m, say, turn, finished } = chat()
    turn(() => {
      m.interruptSession()
      for (const entries of batches) say({ type: 'jsonl:entries', sessionId: 's', entries })
    })
    expect(finished).toHaveBeenCalledOnce()
  })

it('a turn that ended by itself is finished', () => {
  const { turn, finished } = chat()
  turn()
  expect(finished).toHaveBeenCalledOnce()
})

it.each([
  ['Stop', ({ m }: ReturnType<typeof chat>) => m.interruptSession()],
  ['Escape', ({ m }: ReturnType<typeof chat>) => m.escapeSession()],
  ['Ctrl+C in the console, its row still to come', ({ m }: ReturnType<typeof chat>) => { m.sendInput('\x03') }],
  ['Escape in the console, its row still to come', ({ m }: ReturnType<typeof chat>) => { m.sendInput('\x1b') }],
  ['a key in the console', ({ say }: ReturnType<typeof chat>) =>
    say({ type: 'jsonl:entries', sessionId: 's', entries: [{ type: 'user', uuid: 'u', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }] })],
])('a turn the person stopped with %s is not finished; the next one is', (_what, stop) => {
  const one = chat()
  one.turn(() => stop(one))
  expect(one.finished).not.toHaveBeenCalled()
  one.turn()
  expect(one.finished).toHaveBeenCalledOnce()
})

it.each([
  ['a key for a panel of the console, and the turn answered to its end', '\x1b', 'end_turn', 1],
  ['the last words before the stop', '\x03', null, 0],
  ['an arrow key', '\x1b[A', null, 1],
])('%s', (_what, key, stop_reason, told) => {
  const { m, say, turn, finished } = chat()
  turn(() => {
    m.sendInput(key)
    say({ type: 'jsonl:entries', sessionId: 's', entries: [{ type: 'assistant', uuid: 'a', message: { role: 'assistant', stop_reason, content: [{ type: 'text', text: 'Done' }] } }] })
  })
  expect(finished).toHaveBeenCalledTimes(told)
})
