import { streamEntry } from './interrupted-preview.test-support'
import { it, expect } from 'vitest'
import fs from 'node:fs'
import { line, prior, prompt, reply, start, visible, prose } from './interrupted-preview.test-support'
import { interruptedTurn } from './restart-notice'
import { forgetStream } from './stream-delivery'
import { repairJsonlTail } from './jsonl-repair'
import { latestTurnMessage, publishSubmission } from './submission-receipts'

function begin() {
  const { file, s } = start()
  function stream(id = 'msg_live', text = 'reply to ONE') {
    streamEntry(s, { ...reply('stub', null, text, null, id), __streaming: true }, 'ONE')
  }
  function cut(id = 'msg_live') {
    const save = interruptedTurn(s, 'app_closed', true)!
    forgetStream(s, id)
    const before = fs.readFileSync(file)
    save()
    expect(fs.readFileSync(file)).toEqual(before)
  }
  stream()
  return { file, stream, cut }
}

it.each([
  'same-size',
  'longer',
  'append',
  'plain',
  'late partial',
  'late full',
  'two notices',
  'two notices full',
  'late same',
  'replaced after',
])('binds the preview on its first delivery: %s', (mode) => {
  const { file, stream, cut } = begin()
  const replacement = prior() + line(prompt('r', 'a', 'TWO'))
  if (mode === 'same-size' || mode === 'longer') {
    fs.writeFileSync(
      file,
      replacement + (mode === 'longer' ? line({ type: 'progress', uuid: 'prog', parentUuid: 'r' }) : ''),
    )
    stream()
  }
  if (mode === 'append') fs.appendFileSync(file, line(prompt('r', 'q', 'TWO')))
  cut()
  if (mode.startsWith('two')) {
    stream('msg_new', 'second version')
    cut('msg_new')
  }
  if (mode.startsWith('late') || mode.endsWith('full'))
    fs.appendFileSync(
      file,
      line(
        reply(
          'retry',
          'q',
          'replacement',
          mode.endsWith('partial') ? null : 'end_turn',
          mode.endsWith('same') ? 'msg_live' : 'msg_new',
        ),
      ),
    )
  if (mode === 'replaced after') fs.writeFileSync(file, replacement)
  const rows = visible(file)
  const expected =
    mode.startsWith('late') || mode.endsWith('full')
      ? 'replacement'
      : mode === 'two notices'
        ? 'second version'
        : mode === 'plain'
          ? 'reply to ONE'
          : ''
  expect(prose(rows)).toBe('whole' + expected)
  if (mode === 'append') {
    expect(rows.map((r) => r.subtype ?? r.uuid)).toEqual(['p', 'a', 'q', 'r', 'turn_interrupted'])
    expect(rows[4]?.retry).toBeUndefined()
  }
  if (mode.startsWith('two')) expect(rows.filter((r) => r.subtype === 'turn_interrupted')).toHaveLength(2)
})

it.each([
  'after completed',
  'before completed',
  'different complete after two',
  'different complete after three',
  'same id twice',
  'other id tool',
  'retry with user',
  'interrupted user',
])('only the current attempt of each question can supply words: %s', async (mode) => {
  const { file, stream, cut } = begin()
  const retry = line(reply('new', 'q', 'OFFICIAL', 'end_turn', 'msg_third'))
  if (mode === 'before completed') fs.appendFileSync(file, retry)
  cut()
  if (mode.startsWith('different') || mode === 'same id twice') {
    const id = mode === 'same id twice' ? 'msg_live' : 'msg_two'
    stream(id, 'SECOND')
    cut(id)
  }
  if (mode.includes('after three')) {
    stream('msg_four', 'FOUR')
    cut('msg_four')
  }
  if (mode.startsWith('different') || mode === 'after completed') fs.appendFileSync(file, retry)
  if (mode === 'other id tool') fs.appendFileSync(file, line(reply('new', 'q', 'NEW', 'tool_use', 'msg_other')))
  if (mode === 'retry with user')
    fs.appendFileSync(
      file,
      line(prompt('r', 'q', 'TWO')) + line(reply('new', 'r', 'OFFICIAL', 'end_turn', 'msg_three')),
    )
  if (mode === 'interrupted user') fs.appendFileSync(file, line(prompt('r', 'q', '[Request interrupted by user]')))
  await repairJsonlTail(file)
  const expected: Record<string, string> = {
    'same id twice': 'SECOND',
    'other id tool': 'NEW',
    'retry with user': 'reply to ONEOFFICIAL',
    'interrupted user': 'reply to ONE',
  }
  const rows = visible(file)
  expect(prose(rows)).toBe('whole' + (expected[mode] ?? 'OFFICIAL'))
  if (mode.startsWith('different'))
    expect(rows.filter((r) => r.subtype === 'turn_interrupted')).toHaveLength(mode.endsWith('two') ? 2 : 3)
})

it('never assigns a stream that began before any question was known', () => {
  const { file, s } = start()
  fs.writeFileSync(file, '')
  const frame = { ...reply('stub', null, 'unowned'), __streaming: true }
  streamEntry(s, frame, 'ONE')
  fs.writeFileSync(file, line(prompt('r', null, 'TWO')))
  streamEntry(s, frame, 'TWO')
  interruptedTurn(s, 'chat_closed', true)!()
  expect(prose(visible(file))).toBe('')
})

it.each([false, true])('keeps the base notice and Retry across the shutdown boundary (later receipt = %s)', (later) => {
  const { file, s } = start()
  publishSubmission(s, { id: 'one', text: 'ONE', state: 'read', uuid: 'q', createdAt: 1 })
  streamEntry(s, { ...reply('stub', null, 'reply to ONE'), __streaming: true }, 'ONE')
  if (later) {
    fs.appendFileSync(file, line(prompt('r', 'q', 'TWO')))
    publishSubmission(s, { id: 'two', text: 'TWO', state: 'read', uuid: 'r', createdAt: 2 })
  }
  expect(latestTurnMessage(s)?.text).toBe(later ? 'TWO' : 'ONE')
  interruptedTurn(s, 'app_closed', true)!()
  const notice = visible(file).find((row) => row.subtype === 'turn_interrupted')
  expect(notice?.parentUuid).toBe(later ? 'r' : 'q')
  expect(notice?.retry?.text).toBe(later ? 'TWO' : 'ONE')
})
