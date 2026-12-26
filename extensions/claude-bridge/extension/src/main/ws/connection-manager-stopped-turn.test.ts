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

it('a turn that ended by itself is finished', () => {
  const { turn, finished } = chat()
  turn()
  expect(finished).toHaveBeenCalledOnce()
})

it.each([
  ['Stop', ({ m }: ReturnType<typeof chat>) => m.interruptSession()],
  ['Escape', ({ m }: ReturnType<typeof chat>) => m.escapeSession()],
  ['a key in the console', ({ say }: ReturnType<typeof chat>) =>
    say({ type: 'jsonl:entries', sessionId: 's', entries: [{ type: 'user', uuid: 'u', message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }] })],
])('a turn the person stopped with %s is not finished; the next one is', (_what, stop) => {
  const one = chat()
  one.turn(() => stop(one))
  expect(one.finished).not.toHaveBeenCalled()
  one.turn()
  expect(one.finished).toHaveBeenCalledOnce()
})
