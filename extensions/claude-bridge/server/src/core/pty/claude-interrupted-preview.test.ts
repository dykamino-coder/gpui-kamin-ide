import { streamEntry } from './interrupted-preview.test-support'
import { it, expect } from 'vitest'
import fs from 'node:fs'
import { join } from 'node:path'
import { interruptedTurn, noticesBefore } from './restart-notice'
import { tmp, line, read, sessionAt, visible, prose } from './interrupted-preview.test-support'
import type { ChatRow } from '@kamin/bridge-client/chat-view'
import { repairJsonlTail } from './jsonl-repair'
import { streamDelta, forgetStream } from './stream-delivery'
const text = (text: string) => ({ type: 'text', text })
const user = (uuid: string, parentUuid: string | null, content: unknown) => ({
  type: 'user',
  uuid,
  parentUuid,
  sessionId: 'native',
  message: { role: 'user', content },
})
const answer = (
  uuid: string,
  parentUuid: string,
  content: unknown[],
  stop_reason: string | null = null,
  id = 'msg_live',
) => ({
  type: 'assistant',
  uuid,
  parentUuid,
  sessionId: 'native',
  message: { role: 'assistant', id, model: 'fixture', content, stop_reason },
})
const call = { type: 'tool_use', id: 't', name: 'sample', input: {} }
const result = { type: 'tool_result', tool_use_id: 't', content: 'sample result' }
for (const mode of [
  'normal',
  'done',
  'partial',
  'tool',
  'mixed',
  'pair',
  'changed',
  'next-user',
  'rewound',
  'interrupted',
  'idle',
  'side',
  'late-final',
  'split',
  'notice',
  'torn',
  'no-prompt',
  'prose-only',
  'previous-tool',
  'mixed-whole',
  'tool-notice',
  'tool-notice-closed',
  'after-retry',
  'next-before-cut',
]) {
  it('Claude ' + mode, async () => {
    const dir = tmp(),
      file = join(dir, 'native.jsonl'),
      s = sessionAt(dir, file)
    const prior = [user('q0', null, 'earlier'), answer('a0', 'q0', [text('whole')], 'end_turn', 'msg_old')]
    const turn = [...prior, user('q', 'a0', 'question')]
    fs.writeFileSync(file, turn.map(line).join(''))
    if (mode === 'no-prompt') fs.writeFileSync(file, prior.map(line).join(''))
    if (mode === 'next-before-cut') {
      fs.appendFileSync(
        file,
        line(answer('a', 'q', [text('first second')], 'end_turn')) + line(user('q2', 'a', 'next question')),
      )
    }
    if (mode === 'previous-tool') fs.appendFileSync(file, line(answer('u', 'q', [call])))
    const blocks = ['tool', 'pair', 'previous-tool'].includes(mode)
      ? [call, text('first second')]
      : ['mixed', 'split'].includes(mode)
        ? [text('first '), call, text('second')]
        : ['mixed-whole', 'tool-notice', 'tool-notice-closed'].includes(mode)
          ? [text('first second'), call]
          : [text('first second')]
    const snapshot = { ...answer('stream', 'q', blocks), __streaming: true }
    streamEntry(s, snapshot, 'question')
    const notice = mode === 'idle' || mode === 'prose-only' ? undefined : interruptedTurn(s, 'app_closed', true)
    const append = (r: unknown) => fs.appendFileSync(file, line(r))
    if (mode === 'tool' || mode === 'pair') append(answer('u', 'q', [call]))
    if (mode === 'pair') append(user('r', 'u', [result]))
    if (mode === 'mixed') append(answer('mix', 'q', [text('first '), call]))
    if (mode === 'split') {
      append(answer('p', 'q', [text('first ')]))
      append(answer('u', 'p', [call]))
    }
    if (mode.startsWith('tool-notice')) {
      append(answer('m', 'q', blocks, 'tool_use'))
      append(user('r', 'm', [result]))
      append(
        user(
          'q2',
          'r',
          mode === 'tool-notice' ? '[Request interrupted by user for tool use]' : '[Request interrupted by user]',
        ),
      )
    }
    if (mode === 'after-retry') append(answer('replacement', 'q', [text('successful retry')], 'end_turn', 'msg_retry'))
    if (mode === 'mixed-whole') append(answer('m', 'q', blocks))
    if (mode === 'torn') fs.appendFileSync(file, '{"type":"assistant","uuid":"broken",')
    if (mode === 'prose-only') append(answer('p', 'q', [text('written')]))
    if (mode === 'done' || mode === 'notice' || mode === 'next-user' || mode === 'interrupted')
      append(answer('a', 'q', [text('first second')], 'end_turn'))
    if (mode === 'changed') append(answer('a', 'q', [text('revised final')], 'end_turn'))
    if (mode === 'partial') append(answer('p', 'q', [text('first ')]))
    if (mode === 'next-user') append(user('q2', 'a', 'next question'))
    if (mode === 'notice') append(user('q2', 'a', '[Request interrupted by user]'))
    if (mode === 'interrupted') append(user('q2', 'a', '[Request interrupted by user for tool use]'))
    if (mode === 'rewound') fs.writeFileSync(file, prior.map(line).join(''))
    if (mode === 'side')
      append({ ...answer('side', 'q', [text('side answer')], 'end_turn', 'msg_side'), isSidechain: true })
    if (mode === 'late-final') {
      streamEntry(s, { ...answer('stream', 'q', [text('final revision')], 'end_turn'), __streaming: false }, 'question')
      append(answer('a', 'q', [text('final revision')], 'end_turn'))
    }
    forgetStream(s, 'msg_live')
    const original = fs.readFileSync(file)
    notice?.()
    notice?.()
    expect(fs.readFileSync(file)).toEqual(original)
    await repairJsonlTail(file)
    const first = read(file)
    await repairJsonlTail(file)
    expect(read(file)).toEqual(first)
    expect(first.slice(0, 2)).toEqual(prior)

    const ids = new Set(first.map((r) => r.uuid))
    expect(first.every((r) => !r.parentUuid || ids.has(r.parentUuid))).toBe(true)
    const recorded = JSON.stringify(first)
    if (['tool', 'previous-tool', 'mixed', 'split', 'mixed-whole', 'pair'].includes(mode))
      expect(recorded).not.toMatch(/tool_use|tool_result/)
    const shown = prose(visible(file))
    const kept = [
      'normal',
      'done',
      'notice',
      'next-user',
      'interrupted',
      'next-before-cut',
      'tool-notice',
      'tool-notice-closed',
    ]
    expect(shown.split('first second').length - 1).toBe(kept.includes(mode) ? 1 : 0)
    expect(shown).not.toContain('first first')
    if (mode === 'prose-only') expect(shown).not.toContain('written')
    if (mode === 'partial') expect(prose(first as ChatRow[])).toBe('whole')
    if (mode === 'next-user' || mode === 'next-before-cut')
      expect(visible(file).findLast((r) => r.type === 'user')?.uuid).toBe('q2')
  })
}

it.each(['chat_closed', 'app_closed', 'server_restart', 'computer_away'] as const)(
  'replays only the displayed text after %s, including a client with the entire native prefix',
  async (cause) => {
    const dir = tmp(),
      file = join(dir, 'cut.jsonl'),
      s = sessionAt(dir, file)
    fs.writeFileSync(file, line(user('q', null, 'List things')))
    const snapshot = {
      ...answer('stub', 'q', [{ type: 'thinking', thinking: 'hidden' }, text('1. A')]),
      parentUuid: null,
      __streaming: true,
    }
    streamEntry(s, snapshot, 'List things')
    streamDelta(s, { msgId: 'msg_live', blockIdx: 1, kind: 'text', appendText: '\n2. B' })
    const stop = interruptedTurn(s, cause, true)!
    forgetStream(s, 'msg_live')
    stop()
    expect(prose(visible(file))).toBe('1. A\n2. B')
    const saved = await noticesBefore(file, fs.statSync(file).size)
    expect(saved).toHaveLength(1)
    expect(saved[0]).toMatchObject({ interruptedPreview: { text: '1. A\n2. B', question: 'q' } })
    expect(JSON.stringify(saved)).not.toContain('hidden')
    fs.appendFileSync(file, line(answer('a', 'q', [text('Native revision')], 'end_turn')))
    expect(prose(visible(file))).toBe('Native revision')
  },
)

it('a parentless stream cannot move to a later question while still active', () => {
  const dir = tmp(),
    file = join(dir, 'cut.jsonl'),
    s = sessionAt(dir, file)
  fs.writeFileSync(file, line(user('q', null, 'One')))
  const stub = { ...answer('stub', 'q', [text('One answer')]), parentUuid: null, __streaming: true }
  streamEntry(s, stub, 'One')
  fs.appendFileSync(file, line(user('q2', 'q', 'Two')))
  streamEntry(s, stub, 'One')
  interruptedTurn(s, 'chat_closed', true)!()
  expect(prose(visible(file))).toBe('')
})

it('does not transfer a parentless preview to a different transcript with the same size', () => {
  const dir = tmp()
  const first = join(dir, 'one.jsonl')
  const second = join(dir, 'two.jsonl')
  fs.writeFileSync(first, line(user('a', null, 'One')))
  fs.writeFileSync(second, line(user('b', null, 'Two')))
  const s = sessionAt(dir, first)
  streamEntry(s, { ...answer('stub', 'a', [text('One answer')]), parentUuid: null, __streaming: true }, 'One')
  s.jsonlWatcher = sessionAt(dir, second).jsonlWatcher
  interruptedTurn(s, 'chat_closed', true)!()
  expect(prose(visible(second))).toBe('')
})
