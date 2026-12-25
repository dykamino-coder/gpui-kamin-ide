import { expect, it } from 'vitest'
import { foldAssistantEntries, progressNotes, type NoteRecord } from '../transcript.js'
import { recordText } from '../session/replies.js'

const row = (uuid: string, block: unknown, thinkingDisplay?: string): NoteRecord =>
  ({ type: 'assistant', uuid, thinkingDisplay, message: { id: 'm', content: [block] } })
const thought = { type: 'thinking', thinking: 'Weighing two ways' }
const note = { type: 'thinking', thinking: 'Taking the first way.', narration: true }
const call = { type: 'tool_use', id: 't', name: 'Read', input: {} }

it('tells a note from reasoning, in the records of a message and in the joined one', () => {
  const rows = [row('a', thought, 'summarized'), row('b', note, 'summarized'), row('c', call)]
  expect(rows.flatMap(progressNotes)).toEqual([{ index: 0, text: 'Taking the first way.', summary: true }])
  const [joined] = foldAssistantEntries(rows)
  expect(progressNotes(joined!)).toEqual([{ index: 1, text: 'Taking the first way.', summary: true }])
  expect(recordText(joined as never)).toEqual({ text: '', thinking: 'Weighing two ways\nTaking the first way.', notes: ['Taking the first way.'] })
})

it('takes every shown update for a note without the label, and nothing empty', () => {
  expect(progressNotes(row('a', thought, 'updates'))).toEqual([{ index: 0, text: 'Weighing two ways', summary: false }])
  expect(progressNotes(row('b', { type: 'thinking', thinking: ' ', narration: true }))).toEqual([])
  expect(progressNotes({ type: 'assistant', message: { content: 'plain' } })).toEqual([])
})
