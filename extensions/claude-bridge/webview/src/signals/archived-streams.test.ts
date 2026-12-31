import { afterEach, expect, it } from 'vitest'
import {
  abortStreamingForTab, appendJsonlEntries, applyStreamingDelta, applyStreamingEntry, forgetJsonlTab,
  getJsonlEntries, replaceWindowWithSegment, setArchivedView,
} from './jsonl'
import { pauseStreamingForTab } from './jsonl-streaming'
import type { JsonlEntryData } from '../types/jsonl'

const tab = 'archive-stream'
const other = 'another-tab'
const stub = (id: string, text = '') => ({
  type: 'assistant', uuid: 'stream-' + id, __streaming: true,
  message: { id, role: 'assistant', content: [{ type: 'text', text }, { type: 'thinking', thinking: '' }] },
}) as unknown as JsonlEntryData
const delta = (msgId: string, appendText: string, tabId = tab) =>
  applyStreamingDelta(tabId, { msgId, blockIdx: 0, kind: 'text', appendText })
const content = (id: string, tabId = tab) => getJsonlEntries(tabId).find(e => e.message?.id === id)?.message?.content
afterEach(() => { forgetJsonlTab(tab); forgetJsonlTab(other) })

it('keeps text and thinking that begin before and during archive navigation, without touching the archive', () => {
  applyStreamingEntry(tab, stub('early', 'A'))
  setArchivedView(tab, '', 'end')
  replaceWindowWithSegment(tab, [stub('early', 'archive')])
  delta('early', 'B')
  applyStreamingEntry(tab, stub('late', 'C'))
  delta('late', 'D')
  applyStreamingDelta(tab, { msgId: 'late', blockIdx: 1, kind: 'thinking', appendText: 'reason' })
  expect(content('early')).toMatchObject([{ text: 'archive' }, { thinking: '' }])
  expect(content('late')).toBeUndefined()
  setArchivedView(tab, null)
  expect(content('early')).toMatchObject([{ text: 'AB' }, { thinking: '' }])
  expect(content('late')).toMatchObject([{ text: 'CD' }, { thinking: 'reason' }])
})

it('freezes the hidden live answer on interrupt without affecting a sibling or a reopened tab', () => {
  setArchivedView(tab, '', 'end')
  applyStreamingEntry(tab, stub('same', 'before'))
  applyStreamingEntry(other, stub('same', 'other'))
  abortStreamingForTab(tab)
  delta('same', ' ignored')
  applyStreamingEntry(tab, stub('same', 'late'))
  delta('same', ' continued', other)
  setArchivedView(tab, null)
  expect(content('same')).toMatchObject([{ text: 'before' }, {}])
  expect(getJsonlEntries(tab)[0]?.__streaming).toBe(false)
  expect(content('same', other)).toMatchObject([{ text: 'other continued' }, {}])
  forgetJsonlTab(tab)
  applyStreamingEntry(tab, stub('same', 'new'))
  expect(content('same')).toMatchObject([{ text: 'new' }, {}])
})

it.each(['live', 'stopped', 'finished'])('resumes only a paused live block behind the archive (%s)', state => {
  applyStreamingEntry(tab, { ...stub('one', 'A'), __streaming: state !== 'finished' })
  setArchivedView(tab, '', 'end')
  replaceWindowWithSegment(tab, [stub('one', 'archive')])
  pauseStreamingForTab(tab)
  if (state === 'stopped') abortStreamingForTab(tab)
  delta('one', 'B')
  expect(content('one')).toMatchObject([{ text: 'archive' }, {}])
  setArchivedView(tab, null)
  expect(content('one')).toMatchObject([{ text: state === 'live' ? 'AB' : 'A' }, {}])
})

it('publishes a pending delta on Stop, ignores even a late final snapshot and still accepts the journal', () => {
  const text = 'Please see [ref](https://example.org/path'
  applyStreamingEntry(tab, { ...stub('reply'), __streamingActiveBlock: 0 })
  delta('reply', text)
  abortStreamingForTab(tab)
  const frozen = getJsonlEntries(tab)[0]
  expect(frozen?.__streaming).toBe(false)
  expect(frozen?.__streamingActiveBlock).toBeUndefined()
  expect(content('reply')).toMatchObject([{ text }, {}])
  delta('reply', ')')
  applyStreamingEntry(tab, { ...stub('reply', 'late'), __streaming: false })
  expect(getJsonlEntries(tab)[0]).toBe(frozen)
  appendJsonlEntries(tab, [{ type: 'assistant', uuid: 'saved',
    message: { id: 'reply', role: 'assistant', content: [{ type: 'text', text: 'saved words' }] } }])
  expect(getJsonlEntries(tab)).toHaveLength(1)
  expect(content('reply')).toEqual([{ type: 'text', text: 'saved words' }])
})
