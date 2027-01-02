// A call the CLI has no result for is told to the person, not to the model; a
// question or a plan that was answered after its call ended shows no failure.
import { expect, it } from 'vitest'
import { buildToolResultMap, RenderModels, serviceLabel, type ChatRow } from '../../chat-view.js'
import { planAnswerMessage, questionAnswerMessage, STOPPED_CALL } from '../../transcript.js'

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

it.each([['a line', `Error: ${STOPPED_CALL}`], ['blocks', [{ type: 'text', text: `Error: ${STOPPED_CALL}` }]]])('a call the person stopped, answered by the bridge itself in %s, says so in plain words', (_, text) => {
  const results = buildToolResultMap([call('b', 'mcp__bridge__Bash'), result('b', text), call('q', 'mcp__bridge__AskUserQuestion', question), result('q', text)])
  expect(results.get('b')).toMatchObject({ content: 'Stopped while it ran. It may have run in part.', isError: true })
  expect(results.get('q')).toMatchObject({ content: 'Not answered before the chat stopped.', isError: true })
})

/** What each engine leaves in the journal of a call cut by the Stop button, and by "interrupt and send": the same words. */
const cut = [
  ['claude', '[Tool call did not complete: the turn was ended to deliver the message that follows. Nothing refused it; re-run it if still needed.]'],
  ['codex', `Error: ${STOPPED_CALL}`],
  ['antigravity', `Error: ${STOPPED_CALL}`],
] as const
it.each(cut)('%s: a call cut by Stop, with a message after it or without, is not said to make way for one', (_, text) => {
  for (const after of [[], [prompt('the next message')]]) {
    const said = buildToolResultMap([call('a', 'Bash'), result('a', text), ...after]).get('a')
    expect(said).toMatchObject({ content: expect.stringMatching(/^Stopped (before it finished|while it ran)\. It may have run in part\.$/), isError: true })
  }
})

const stopped = 'The tool was stopped while running, not refused before it ran. It may have run in part or in full, ' +
  'and its changes may have been written. No permission prompt was involved. Work it started elsewhere (a remote ' +
  'command, a background process) may still be running, so check before starting the same work again. ' +
  'The instruction to stop and wait still stands.'

it.each(engines)('%s: shows the outcome of a stopped command and question without the model instructions', (engine, server) => {
  const entries = [call('cmd', server + 'Bash'), result('cmd', stopped),
    call('q', server + 'AskUserQuestion', question), result('q', [{ type: 'text', text: stopped }]),
    call('quoted', server + 'Read'), result('quoted', stopped, false)]
  const original = JSON.stringify(entries)
  const results = buildToolResultMap(entries)
  expect(results.get('cmd')?.content).toBe('Stopped while it ran. It may have run in part.')
  expect(results.get('q')?.content).toBe('Not answered before the chat stopped.')
  expect(results.get('quoted')?.content).toBe(stopped)
  expect(serviceLabel({ ...prompt(stopped), engine, isMeta: true })).toBe(results.get('cmd')?.content)
  expect(JSON.stringify(entries)).toBe(original)
})

it('keeps a failed test that quotes the stop instructions', () => {
  for (const text of [`Assertion failed: ${stopped}`, `${stopped}\nexpected false`, stopped.replace('It may', 'It might')]) {
    const results = buildToolResultMap([call('test', 'Bash'), result('test', text)])
    expect(results.get('test')?.content).toBe(text)
  }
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

const later = (rows: ChatRow[], ...ids: string[]) => {
  const results = buildToolResultMap(rows)
  return ids.map(id => results.get(id)?.answeredLater === true)
}
const ask = (id: string, input: unknown = question) => [call(id, 'mcp__bridge__AskUserQuestion', input), result(id, INTERRUPTED)]
const propose = (id: string, input: unknown = {}) => [call(id, 'ExitPlanMode', input), result(id, INTERRUPTED)]
const approved = (text: string) => prompt(planAnswerMessage(text, 'I approve the plan. Carry it out.'))

it('a call that does not say what it asks takes only an answer that quotes no other call', () => {
  // Claude Code 2.1.336 leaves the plan out of some calls; 2.1.354 writes it.
  expect(later([...propose('empty'), ...propose('p', plan), approved(plan.plan)], 'empty', 'p')).toEqual([false, true])
  expect(later([...propose('empty'), ...propose('p', plan), approved(plan.plan), approved('# Other')], 'empty', 'p')).toEqual([true, true])
  expect(later([...ask('blank', {}), ...ask('q'), prompt(questionAnswerMessage(['Which color?'], 'Blue'))], 'blank', 'q')).toEqual([false, true])
  expect(later([approved('# Other'), ...propose('after')], 'after')).toEqual([false])
})

it('one answer settles one call: the last one before it that asked the same and failed', () => {
  const answer = prompt(questionAnswerMessage(['Which color?'], 'Blue'))
  expect(later([...ask('one'), answer, ...ask('two')], 'one', 'two')).toEqual([true, false])
  expect(later([...ask('one'), ...ask('two'), answer], 'one', 'two')).toEqual([false, true])
  expect(later([...ask('one'), answer, ...ask('two'), answer], 'one', 'two')).toEqual([true, true])
  expect(later([...ask('one'), call('two', 'mcp__bridge__AskUserQuestion', question), result('two', 'Red', false), answer], 'one', 'two')).toEqual([true, false])
  // A compaction writes the last calls and messages once more.
  expect(later([...ask('one'), ...ask('two'), answer, ...ask('two'), answer], 'one', 'two')).toEqual([false, true])
})

it('older rows that hold the quoted call take the answer back from one that says nothing', () => {
  const tail = [...propose('empty'), approved(plan.plan)]
  const older = propose('p', plan)
  const models = new RenderModels((_tab, since) => (since === 1 ? older.length : 0))
  expect(models.results.get('t', tail, 1).map?.get('empty')?.answeredLater).toBe(true)
  const { map } = models.results.get('t', [...older, ...tail], 2)
  expect(map?.get('p')?.answeredLater).toBe(true)
  expect(map?.get('empty')).toMatchObject({ content: 'Not answered before the chat stopped.', isError: true })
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
