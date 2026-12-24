import { describe, expect, it } from 'vitest'
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { wholeTurns } from './whole-turns'
import type { LogItem } from './unified-log'

const items = (...entries: JsonlEntry[]): LogItem[] =>
  entries.map((entry, i) => ({ entry, offset: i * 10, end: (i + 1) * 10 }) as LogItem)
const row = (uuid: string, type: 'user' | 'assistant', content: string | ContentBlock[], id?: string): JsonlEntry =>
  ({ type, uuid, parentUuid: null, message: { role: type, content, ...(id ? { id } : {}) } }) as JsonlEntry
const ask = (uuid: string) => row(uuid, 'user', 'question')
const call = (uuid: string, id: string | undefined, ...calls: string[]) =>
  row(
    uuid,
    'assistant',
    calls.map((t) => ({ type: 'tool_use' as const, id: t, name: 'Read', input: {} })),
    id,
  )
const answer = (uuid: string, ...calls: string[]) =>
  row(
    uuid,
    'user',
    calls.map((t) => ({ type: 'tool_result' as const, tool_use_id: t, content: 'ok' })),
  )
const reply = (uuid: string, id: string) => row(uuid, 'assistant', [{ type: 'text', text: 'answer' }], id)
const image: ContentBlock = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AA==' } }
const uuids = (list: readonly LogItem[]) => list.map((i) => i.entry.uuid)

describe('wholeTurns with a call that never got its result', () => {
  it('goes past the call once the model has answered again', () => {
    const cut = items(ask('u1'), call('a1', 'm1', 't1'), ask('u2'))
    expect(uuids(wholeTurns(cut))).toEqual(['u1'])
    const later = items(ask('u1'), call('a1', 'm1', 't1'), ask('u2'), reply('a2', 'm2'))
    expect(uuids(wholeTurns(later))).toEqual(['u1', 'a1', 'u2', 'a2'])
  })

  it('keeps the next reply for later while its own call is running', () => {
    const running = items(ask('u1'), call('a1', 'm1', 't1'), ask('u2'), call('a2', 'm2', 't2'))
    expect(uuids(wholeTurns(running))).toEqual(['u1', 'a1', 'u2'])
  })

  it('goes past the unanswered one of two parallel calls', () => {
    const cut = [ask('u1'), call('a1', 'm1', 't1'), call('a1b', 'm1', 't2'), answer('r1', 't1'), ask('u2')]
    expect(uuids(wholeTurns(items(...cut)))).toEqual(['u1'])
    expect(uuids(wholeTurns(items(...cut, reply('a2', 'm2'))))).toHaveLength(6)
  })

  it('does not close calls between the rows of one reply', () => {
    // Claude writes one row per block, with a finished call's result between them.
    const rows = [call('a1', 'm1', 't1'), row('a1b', 'assistant', [{ type: 'text', text: 'and' }], 'm1')]
    expect(wholeTurns(items(ask('u1'), ...rows))).toHaveLength(1)
    const more = [...rows, call('a1c', 'm1', 't2'), answer('r2', 't2')]
    expect(wholeTurns(items(ask('u1'), ...more))).toHaveLength(1)
    expect(wholeTurns(items(ask('u1'), ...more, answer('r1', 't1')))).toHaveLength(6)
  })

  it('does not take a picture made by one call for the next reply', () => {
    // Antigravity writes a finished picture as its own row while a parallel call runs.
    const rows = [call('a1', 'a1', 't1', 't2'), answer('r1', 't1'), row('i1', 'assistant', [image], 'i1')]
    expect(wholeTurns(items(ask('u1'), ...rows))).toHaveLength(1)
    expect(wholeTurns(items(ask('u1'), ...rows, answer('r2', 't2')))).toHaveLength(5)
  })

  it('does not close a call on a row that names no reply', () => {
    const rows = [call('a1', 'a1', 't1'), call('x1', undefined, 'x'), answer('x2', 'x')]
    expect(wholeTurns(items(ask('u1'), ...rows))).toHaveLength(1)
  })
})
