// A call the CLI has no result for is told to the person, not to the model; a
// question or a plan that was answered after its call ended shows no failure.
import { expect, it } from 'vitest'
import { buildToolResultMap, RenderModels, type ChatRow } from '../../chat-view.js'
import { planAnswerMessage, questionAnswerMessage } from '../../transcript.js'

const INTERRUPTED = "[Tool call interrupted: the session ended before this call's result was recorded, so its outcome is unknown. Check whether it took effect before relying on it or running it again.]"
const row = (type: 'assistant' | 'user', content: unknown) => ({ type, message: { role: type, content } }) as unknown as ChatRow
const call = (id: string, name: string, input: unknown = {}) => row('assistant', [{ type: 'tool_use', id, name, input }])
const result = (id: string, content: unknown, is_error = true) => row('user', [{ type: 'tool_result', tool_use_id: id, content, is_error }])
const prompt = (text: string) => row('user', text)

const question = { questions: [{ question: 'Which color?', options: ['Red', 'Blue'] }] }
const plan = { plan: '# Plan\nPaint the wall' }
/** How each engine records a call whose session ended, and the name it gives the tool. */
const engines = [
  ['claude', 'mcp__bridge__', INTERRUPTED],
  ['codex', 'mcp__bridge_interactive__', [{ type: 'text', text: 'Session restarting' }]],
  ['antigravity', 'mcp__bridge__', 'Error: the chat was closed'],
] as const

it('says in plain words why a call has no result', () => {
  const results = buildToolResultMap([call('a', 'Bash'), result('a', INTERRUPTED), call('b', 'Bash'), result('b', [{ type: 'text', text: INTERRUPTED }]),
    call('c', 'Edit'), result('c', '[Tool call skipped: the turn paused before this call ran. Nothing refused it and it had no effects; re-run it if still needed.]')])
  expect(results.get('a')).toMatchObject({ content: 'Interrupted: the chat stopped before the result came. It may have run.', isError: true })
  expect(results.get('b')?.content).toBe(results.get('a')?.content)
  expect(results.get('c')?.content).toBe('Not run: the turn ended first.')
})

it('leaves what a tool printed alone', () => {
  const printed = `[Tool call interrupted: is a line of the log\n${INTERRUPTED}\nend`
  expect(buildToolResultMap([call('a', 'Bash'), result('a', printed, false)]).get('a')).toMatchObject({ content: printed, isError: false })
})

it.each(engines)('%s: a question and a plan answered later show no failure', (_engine, server, text) => {
  const results = buildToolResultMap([call('q', `${server}AskUserQuestion`, question), result('q', text),
    prompt(questionAnswerMessage(['Which color?'], 'Blue')),
    call('p', `${server}ExitPlanMode`, plan), result('p', text), prompt(planAnswerMessage(plan.plan, 'I approve the plan. Carry it out.'))])
  for (const id of ['q', 'p']) expect(results.get(id)).toEqual({ content: '', isError: false, answeredLater: true })
})

it('a question nobody answered says so, and the answer of another one does not settle it', () => {
  const results = buildToolResultMap([call('q', 'mcp__bridge__AskUserQuestion', question), result('q', INTERRUPTED),
    call('n', 'mcp__bridge__AskUserQuestion', { question: 'How many?' }), result('n', INTERRUPTED),
    prompt(questionAnswerMessage(['How many?'], 'Two'))])
  expect(results.get('q')).toMatchObject({ content: 'Not answered before the chat stopped.', isError: true })
  expect(results.get('n')?.answeredLater).toBe(true)
})

it('the answer settles the question when it arrives, and when older rows come in front', () => {
  const asked = [call('q', 'mcp__bridge__AskUserQuestion', question), result('q', INTERRUPTED)]
  const answer = prompt(questionAnswerMessage(['Which color?'], 'Blue'))
  const live = new RenderModels()
  const before = live.results.get('t', asked, 1)
  expect(before.map?.get('q')?.isError).toBe(true)
  const { revision } = before
  const after = live.results.get('t', [...asked, answer], 2)
  expect(after.map?.get('q')?.answeredLater).toBe(true)
  expect(after.revision).not.toBe(revision)
  expect(after.totalChars).toBe(0)

  const older = new RenderModels((_tab, since) => (since === 1 ? asked.length : 0))
  older.results.get('t', [answer], 1)
  expect(older.results.get('t', [...asked, answer], 2).map?.get('q')?.answeredLater).toBe(true)
})
