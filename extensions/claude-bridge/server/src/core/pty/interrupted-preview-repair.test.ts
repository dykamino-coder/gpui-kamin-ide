import { streamEntry } from './interrupted-preview.test-support'
import { it, expect } from 'vitest'
import fs from 'node:fs'
import { start, prompt, reply, line, visible, read, prose } from './interrupted-preview.test-support'
import { readJournalCursor } from './claude-journal-cursor'
import { repairJsonl } from './session-resume-helpers'
import { repairJsonlTail } from './jsonl-repair'
import { interruptedTurn } from './restart-notice'

it.each(['LF', 'missing LF', 'missing LF finished', 'missing LF synthetic id', 'missing LF mixed'])(
  'leaves the native continuation safe after a flush with %s',
  async (mode) => {
    const { file, s } = start()
    const done = mode.endsWith('finished')
    const row = reply(
      'incomplete',
      'q',
      'partial',
      done ? 'end_turn' : null,
      mode.endsWith('id') ? 'other' : 'msg_live',
    )
    if (mode.endsWith('mixed')) row.message.content.push({ type: 'thinking', thinking: 'hidden' })
    streamEntry(s, { ...row, parentUuid: null, __streaming: true }, 'ONE')
    fs.appendFileSync(file, JSON.stringify(row) + (mode === 'LF' ? '\n' : ''))
    const original = fs.readFileSync(file)
    interruptedTurn(s, 'chat_closed', true)!()
    expect(fs.readFileSync(file)).toEqual(original)
    await repairJsonlTail(file)
    // A completed object without LF is not a repair. The normal
    // continuation cursor supplies the separator for that case.
    if (done) await readJournalCursor(file)
    expect(fs.readFileSync(file, 'utf8').endsWith('\n')).toBe(true)
    expect(read(file).at(-1)?.uuid).toBe(done ? 'incomplete' : 'q')
    fs.appendFileSync(file, line(prompt('new', done ? 'incomplete' : 'q', 'NEXT')))
    expect((await repairJsonlTail(file)).droppedUnparseable).toBe(0)
    expect(read(file).at(-1)?.uuid).toBe('new')
    expect(prose(visible(file))).toBe(done ? 'wholepartial' : 'whole')
  },
)

it.each(['plain resume', 'cursor sync'])('keeps the next prompt on %s', async (mode) => {
  const { file } = start()
  fs.appendFileSync(file, JSON.stringify(reply('end', 'q', 'answer')))
  await repairJsonl(file)
  if (mode === 'cursor sync') await readJournalCursor(file)
  expect(fs.readFileSync(file, 'utf8').endsWith('\n')).toBe(true)
  fs.appendFileSync(file, line(prompt('next', 'q', 'NEXT')))
  await repairJsonl(file)
  expect(visible(file).at(-1)?.uuid).toBe('next')
})

it.each([
  'late old',
  'late old sidechain',
  'late old tool',
  'normal fork',
  'late old after whole',
  'same branch',
  'non-native',
])('keeps the active branch and its real parent after %s', async (mode) => {
  const { file } = start()
  const last = {
    ...reply('z', mode === 'same branch' ? 'r' : 'q', 'OLD', null, mode === 'non-native' ? 'local_1' : 'msg_live'),
    ...(mode === 'late old sidechain' && { isSidechain: true }),
  }
  if (mode === 'late old tool') last.message.content.push({ type: 'tool_use', id: 't', name: 'test', input: {} })
  const done = mode === 'late old after whole'
  const fork = line(prompt('r', 'a', 'TWO')) + (done ? line(reply('b', 'r', 'DONE', 'end_turn', 'msg_new')) : '')
  fs.appendFileSync(file, mode === 'normal fork' ? line(last) + fork : fork + line(last))
  await repairJsonlTail(file)
  expect((await readJournalCursor(file)).parent).toBe(done ? 'b' : 'r')
  expect(visible(file).map((r) => r.uuid)).toEqual(done ? ['p', 'a', 'r', 'b'] : ['p', 'a', 'r'])
})
