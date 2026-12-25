import { expect, it, vi } from 'vitest'
import { CONNECTION_LOST, TabElicitations, type ElicitationAction } from '../host/elicitations'

function fixture() {
  const port = {
    send: vi.fn(() => false), asked: vi.fn(), resolved: vi.fn(),
    plans: { conversation: vi.fn((): string | undefined => 'chat'), approve: vi.fn((_plan: string, _mode: unknown) => true), show: vi.fn(), undelivered: vi.fn() },
  }
  const questions = new TabElicitations(port)
  questions.asked({ requestId: 'q', toolName: 'tool', message: '?' })
  return { questions, port }
}

it.each(['accept', 'deny', 'dismiss'] as ElicitationAction[])('preserves an offline %s and its contents', action => {
  const { questions, port } = fixture()
  questions.respond('q', action, { last: 'original' })
  port.send.mockReturnValue(true)
  questions.reconcile(['q'])
  expect(port.send).toHaveBeenLastCalledWith({ type: 'elicitation:response', requestId: 'q', action, content: { last: 'original' } })
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('q')
})

it.each(['expired', 'new-session'])('discards an offline answer after %s', reason => {
  const { questions, port } = fixture()
  questions.respond('q', 'accept')
  port.send.mockClear().mockReturnValue(true)
  if (reason === 'expired') questions.reconcile([])
  else questions.withdrawAll()
  questions.reconcile(['q'])
  expect(port.send).not.toHaveBeenCalled()
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('q', CONNECTION_LOST)
  expect(questions.respond('q', 'accept')).toBe('unknown')
})

it('retries a socket-accepted answer until the server confirms receipt without duplicating the UI receipt', () => {
  const { questions, port } = fixture()
  port.send.mockReturnValue(true)
  questions.respond('q', 'accept')
  // The connection can disappear after send() succeeded but before the server received it.
  questions.reconcile(['q'])
  expect(port.send).toHaveBeenCalledTimes(2)
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('q')
  questions.settle('q')
  questions.reconcile(['q'])
  expect(port.send).toHaveBeenCalledTimes(2)
  expect(questions.has('q')).toBe(false)
})

it('retains an answer when the socket throws during send', () => {
  const { questions, port } = fixture()
  port.send.mockImplementationOnce(() => { throw new Error('closed during send') })
  expect(questions.respond('q', 'accept')).toBe('answered')
  port.send.mockReturnValue(true)
  questions.reconcile(['q'])
  expect(port.resolved).toHaveBeenCalledExactlyOnceWith('q')
})

function planFixture() {
  const made = fixture()
  made.questions.asked({ requestId: 'plan', toolName: 'ExitPlanMode', message: '# Plan' })
  return made
}

it('keeps a plan whose session ended and sends its approval to the same chat', () => {
  const { questions, port } = planFixture()
  questions.withdrawAll()
  questions.reconcile([])
  expect(port.resolved.mock.calls).toEqual([['q', CONNECTION_LOST]])
  port.plans.approve.mockReturnValueOnce(false)
  expect(questions.respond('plan', 'accept', { mode: 'acceptEdits' })).toBe('answered')
  expect(port.plans.undelivered).toHaveBeenCalledExactlyOnceWith('plan')
  questions.respond('plan', 'accept', { mode: 'acceptEdits' })
  expect(port.plans.approve).toHaveBeenLastCalledWith('# Plan', 'acceptEdits')
  expect(port.resolved).toHaveBeenLastCalledWith('plan')
  expect(questions.has('plan')).toBe(false)
  expect(port.send).not.toHaveBeenCalled()
})

it('sends an approval given while the session was already gone', () => {
  const { questions, port } = planFixture()
  questions.respond('plan', 'accept')
  questions.withdrawAll()
  expect(port.plans.approve).toHaveBeenCalledExactlyOnceWith('# Plan', undefined)
})

it('says nothing to the chat about a plan that was turned down', () => {
  const { questions, port } = planFixture()
  questions.withdrawAll()
  questions.respond('plan', 'deny')
  expect(port.plans.approve).not.toHaveBeenCalled()
  expect(port.resolved).toHaveBeenLastCalledWith('plan')
})

it('shows a plan of an earlier tab again and sends its approval to the chat', () => {
  const { questions, port } = fixture()
  const card = { requestId: 'plan', toolName: 'ExitPlanMode', message: '# Plan', askedAt: 5 }
  questions.reopen(card)
  expect(port.plans.show).toHaveBeenCalledExactlyOnceWith(card)
  // The new session does not know it, and that does not take it away.
  questions.reconcile([])
  expect(questions.has('plan')).toBe(true)
  questions.respond('plan', 'accept')
  expect(port.plans.approve).toHaveBeenCalledExactlyOnceWith('# Plan', undefined)
  expect(port.resolved).toHaveBeenLastCalledWith('plan')
})

it('leaves its open questions to the client that took the session, and gets them back with it', () => {
  const { questions, port } = planFixture()
  questions.asked({ requestId: 'answered', toolName: 'tool', message: '?' })
  questions.respond('answered', 'accept')
  questions.taken()
  expect(port.resolved.mock.calls).toEqual([['q'], ['plan']])
  expect(questions.respond('plan', 'accept')).toBe('unknown')
  // The person chose Retry here: the server asks again what is still open.
  port.send.mockReturnValue(true)
  questions.reconcile(['plan', 'answered'])
  expect(port.send).toHaveBeenLastCalledWith(expect.objectContaining({ requestId: 'answered' }))
  questions.asked({ requestId: 'plan', toolName: 'ExitPlanMode', message: '# Plan' })
  expect(questions.respond('plan', 'accept')).toBe('answered')
  expect(port.plans.approve).not.toHaveBeenCalled()
})

it('drops a kept plan when the tab shows another chat or the agent proposes a new one', () => {
  const { questions, port } = planFixture()
  questions.withdrawAll()
  questions.asked({ requestId: 'plan2', toolName: 'ExitPlanMode', message: '# Better' })
  expect(port.resolved).toHaveBeenLastCalledWith('plan')
  port.plans.conversation.mockReturnValue('another')
  questions.withdrawAll()
  expect(port.resolved).toHaveBeenLastCalledWith('plan2', CONNECTION_LOST)
})
