import { it, expect, vi } from 'vitest'
import { useInputHistory } from './useInputHistory'
import type { JsonlEntryData } from '../types/jsonl'

let cleanup: () => void
vi.mock('preact/hooks', () => ({
  useEffect: (fn: () => void) => { cleanup = fn },
  useCallback: (fn: unknown) => fn, useRef: (current: unknown) => ({ current }),
}))

const user = (content: unknown, flags = {}) =>
  ({ type: 'user', message: { role: 'user', content }, ...flags }) as JsonlEntryData

it('keeps metadata, subagents, summaries and tool results out of the draft', () => {
  const h = useInputHistory([])
  h.seedFromEntries('a', [user('mine'), user('subagent', { isSidechain: true }),
    user('summary', { isCompactSummary: true }),
    user([{ type: 'text', text: '<SYSTEM_MESSAGE>private</SYSTEM_MESSAGE>' }], { isMeta: true }),
    user([{ type: 'tool_result' }, { type: 'text', text: 'result' }])])
  expect(h.navigate('a', 'up', 'draft')).toBe('mine')
  expect(h.navigate('a', 'up', '')).toBeNull()
  expect(h.navigate('a', 'down', '')).toBe('draft')
})

it('preserves code and ignores expanded commands and injected rejections', () => {
  const h = useInputHistory([])
  const source = 'render <div>hello</div> if a < b && c > d'
  h.seedFromEntries('a', [user(source), user('<command-name>/run</command-name>'),
    user('expanded body', { isMeta: true }), user('Permission for this tool use was denied.'),
    user('new')])
  expect(h.navigate('a', 'up', '')).toBe('new')
  expect(h.navigate('a', 'up', '')).toBe(source)
  expect(h.navigate('a', 'up', '')).toBeNull()
})

it('merges delivered sends once and keeps the local tail in order', () => {
  const h = useInputHistory([])
  for (const s of ['a', 'b', 'queued']) h.push('t', s)
  h.seedFromEntries('t', ['first', 'a', 'b'].map(s => user(s)))
  expect(Array.from({ length: 5 }, () => h.navigate('t', 'up', ''))).toEqual(['queued', 'b', 'a', 'first', null])
})

it('can seed after an early keypress and retains the last hundred distinct consecutive inputs', () => {
  const h = useInputHistory([])
  h.seedFromEntries('t', [])
  h.seedFromEntries('t', Array.from({ length: 300 }, (_, i) => user(String(i >> 1))))
  for (let i = 149; i >= 50; i--) expect(h.navigate('t', 'up', '')).toBe(String(i))
  expect(h.navigate('t', 'up', '')).toBeNull()
})

it('forgets history and navigation drafts only for closed tabs', () => {
  const h = useInputHistory([{ id: 'open' }])
  h.seedFromEntries('closed', [user('previous')])
  h.navigate('closed', 'up', 'old draft')
  h.push('open', 'keep')
  cleanup()
  expect(h.navigate('closed', 'down', '')).toBeNull()
  h.seedFromEntries('closed', [user('fresh')])
  expect(h.navigate('closed', 'up', '')).toBe('fresh')
  expect(h.navigate('closed', 'up', '')).toBeNull()
  expect(h.navigate('open', 'up', '')).toBe('keep')
})

it('brings the words of the person without the file context and the uploads of then', () => {
  const h = useInputHistory([])
  const context = '\n\n```json editor-context\n{"openedFile":"C:/Example/a.ts"}\n```'
  h.seedFromEntries('t', [user('look' + context), user(context.trim()),
    user('and this' + context + '\nC:/Example/photo.png'),
    user('with a file\nC:/Example/b.txt', { attachmentKinds: ['file'] })])
  expect(h.navigate('t', 'up', '')).toBe('with a file')
  expect(h.navigate('t', 'up', 'with a file')).toBe('and this')
  expect(h.navigate('t', 'up', 'and this')).toBe('look')
  expect(h.navigate('t', 'up', 'look')).toBeNull()
})

it('keeps the changes of every brought message until something is sent', () => {
  const h = useInputHistory([])
  for (const s of ['first', 'second']) h.push('t', s)
  expect(h.navigate('t', 'up', 'my draft')).toBe('second')
  expect(h.navigate('t', 'up', 'second, better')).toBe('first')
  expect(h.navigate('t', 'down', 'first')).toBe('second, better')
  expect(h.navigate('t', 'down', 'second, better')).toBe('my draft')
  h.push('t', 'third')
  expect(h.navigate('t', 'up', '')).toBe('third')
  expect(h.navigate('t', 'up', 'third')).toBe('second')
})
