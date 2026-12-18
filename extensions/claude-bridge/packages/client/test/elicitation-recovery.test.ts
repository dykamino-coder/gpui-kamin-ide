import { expect, it, vi } from 'vitest'
import { CONNECTION_LOST, TabElicitations, type ElicitationAction } from '../host/elicitations'

function fixture() {
  const port = { send: vi.fn(() => false), asked: vi.fn(), resolved: vi.fn() }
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
