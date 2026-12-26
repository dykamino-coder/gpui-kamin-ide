// A question whose call has ended waits until the person answers it or goes on.
import { expect, it, vi } from 'vitest'
import { LeftCards } from '../host/left-cards.js'
import { asked } from '../session/asked-calls.js'
import type { ConversationRecord } from '../session/conversation-records.js'
import { planAnswerMessage, questionAnswerMessage } from '../session/late-answer.js'

const row = (type: 'assistant' | 'user', content: unknown) => ({ type, message: { role: type, content } }) as ConversationRecord
const ask = (question: string) => row('assistant', [{ type: 'tool_use', id: question, name: 'mcp__user-tools__AskUserQuestion', input: { questions: [{ question }] } }])
const ended = (id: string) => row('user', [{ type: 'tool_result', tool_use_id: id, is_error: true, content: '[Tool call interrupted: the session ended.]' }])
const propose = (plan?: string) => row('assistant', [{ type: 'tool_use', id: 'p', name: 'ExitPlanMode', input: plan ? { plan } : {} }])
const says = (text: string) => row('user', text)
const COLOR = asked('question', { questions: [{ question: 'Which color?' }] })

function chat(...rows: ConversationRecord[]) {
  const left = new LeftCards(() => rows)
  const withdraw = vi.fn()
  return { left, withdraw, write: (...live: ConversationRecord[]) => { rows.push(...live); left.read(live) } }
}

it('goes when the person writes something else, once', () => {
  const { left, withdraw, write } = chat(says('Go'), ask('Which color?'))
  left.hold('q', COLOR, withdraw)
  write(ended('Which color?'))
  expect(withdraw).not.toHaveBeenCalled()
  write(says('Never mind'))
  write(says('And now this'))
  expect(withdraw).toHaveBeenCalledOnce()
})

it('stays while the chat only tells of itself, and while another card is answered', () => {
  const { left, withdraw, write } = chat(ask('Which color?'), ask('How many?'))
  left.hold('q', COLOR, withdraw)
  write(says('[Request interrupted by user for tool use]'), says('<task-notification>done</task-notification>'))
  write(says(questionAnswerMessage(['How many?'], 'Two')), row('assistant', [{ type: 'text', text: 'Two, then' }]))
  write(says(planAnswerMessage('# Plan', 'I approve the plan.')))
  expect(withdraw).not.toHaveBeenCalled()
})

it('reads the history: the chat that went on elsewhere has no card, the one that asked again has', () => {
  const on = chat(ask('Which color?'), ended('Which color?'), says('Never mind'))
  on.left.hold('q', COLOR, on.withdraw)
  on.left.read()
  expect(on.withdraw).toHaveBeenCalledOnce()
  const again = chat(ask('Which color?'), says('Ask me again'), ask('Which color?'))
  again.left.hold('q', COLOR, again.withdraw)
  again.left.read()
  expect(again.withdraw).not.toHaveBeenCalled()
})

it('without its call in the history only a message that comes now takes the card away', () => {
  const { left, withdraw, write } = chat(says('Much later'))
  left.hold('q', COLOR, withdraw)
  left.read()
  expect(withdraw).not.toHaveBeenCalled()
  write(says('Never mind'))
  expect(withdraw).toHaveBeenCalledOnce()
})

it.each([['with its text', '# Plan'], ['of a CLI that leaves the text out', undefined]])('a plan %s goes the same way', (_what, plan) => {
  const { left, withdraw, write } = chat(propose(plan))
  left.hold('p', asked('plan', { plan: '# Plan' }), withdraw)
  left.read()
  expect(withdraw).not.toHaveBeenCalled()
  write(says('Another idea'))
  expect(withdraw).toHaveBeenCalledOnce()
})

it('an answered card is let go', () => {
  const { left, withdraw, write } = chat(ask('Which color?'))
  left.hold('q', COLOR, withdraw)()
  write(says('Never mind'))
  expect(withdraw).not.toHaveBeenCalled()
})
