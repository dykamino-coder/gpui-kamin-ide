// The files in fixtures/claude-rewind are journals of Claude Code 2.1.354 run
// against a local fake API: parent links as written, short ids, no other text.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { BranchSegments, branchView, type BranchRow } from '../transcript.js'

const FIXTURES = new URL('./fixtures/claude-rewind/', import.meta.url)
const recorded = (name: string): BranchRow[] =>
  readFileSync(new URL(`${name}.jsonl`, FIXTURES), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as BranchRow)
const read = (rows: readonly BranchRow[]): BranchSegments => {
  const branch = new BranchSegments()
  rows.forEach((row, i) => { branch.add(row, i) })
  return branch
}
/** What was said in a segment, by default the one the chat is in, without what a rewind left. */
const said = (rows: readonly BranchRow[], branch: BranchSegments, k = branch.segments.length - 1): string[] => rows.flatMap((row, i) => {
  if (i < branch.segments[k]!.at || i >= (branch.segments[k + 1]?.at ?? Infinity) || branch.left.some(([from, to]) => i >= from && i < to) || row.isMeta) return []
  const content = row.message?.content as string | { text: string }[] | undefined
  const text = typeof content === 'string' ? content : content?.[0]?.text
  return text && !text.startsWith('<') && !row.isCompactSummary ? [text] : []
})
const prompt = (uuid: string, parentUuid: string | null): BranchRow =>
  ({ type: 'user', uuid, parentUuid, message: { content: uuid } })
const reply = (uuid: string, parentUuid: string): BranchRow => ({ type: 'assistant', uuid, parentUuid })
const boundary = (uuid: string, logicalParentUuid: string): BranchRow =>
  ({ type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid, timestamp: '2026-01-01T00:00:00Z' })

describe('a recorded chat', () => {
  // What the CLI's last request still held, and how many compactions it stood on.
  const cases: Record<string, [number, string[]]> = {
    // /rewind to a message before the compaction, to the first one, and twice.
    before: [0, ['say alpha', 'reply-none', 'say delta', 'reply-delta']],
    first: [0, ['say delta', 'reply-none']],
    again: [0, ['say alpha', 'reply-none', 'say echo', 'reply-echo']],
    'then-compact': [1, ['say echo', 'reply-none']],
    // Bridge's module had the CLI store a notice: /rewind with no message after it, then with one.
    notice: [0, ['say alpha', 'reply', 'say bravo', 'reply']],
    'notice-next': [0, ['say alpha', 'reply', 'say bravo', 'reply', 'say delta', 'reply']],
    'notice-first': [0, []],
    'notice-first-next': [0, ['say delta', 'reply']],
    // The chat was opened again after /compact, then /rewind to that command: the CLI hangs the
    // notice on the last message before the summary.
    'notice-compact': [1, ['say echo', 'reply']],
    // To the /compact command itself: the CLI keeps the summary.
    'compact-command': [1, ['say delta', 'reply-none']],
    // No rewind: the compaction kept some messages word for word.
    auto: [1, ['reply-none', 'say echo', 'reply-none']],
    'summarize-from': [1, ['say bravo', 'reply-bravo', 'say delta', 'reply-delta']],
    'summarize-to': [1, ['say delta', 'reply-none', 'say echo', 'reply-echo']],
    'auto-rewind': [0, ['say alpha', 'reply-none', 'say echo', 'reply-echo']],
    // /rewind and then a compaction, with no message between the two.
    'rewind-compact': [1, ['say echo', 'reply-none']],
    'command-compact': [2, ['say delta', 'reply-none']],
    'tail-compact': [2, ['say echo', 'reply-none']],
    'rewind-summarize-from': [1, ['say bravo', 'reply-bravo', 'say delta', 'reply-delta']],
    'rewind-summarize-to': [1, ['say delta', 'reply-none']],
    // No rewind: /compact, a message, /branch, a message, /compact.
    'compact-branch-compact': [2, []],
  }
  it('has a case for every recording', () => {
    expect(readdirSync(FIXTURES).map((file) => file.replace('.jsonl', '')).sort()).toEqual(Object.keys(cases).sort())
  })
  it.each(Object.entries(cases))('%s', (name, [compactions, talk]) => {
    const rows = recorded(name)
    const branch = read(rows)
    expect(branch.segments).toHaveLength(compactions + 1)
    expect(said(rows, branch)).toEqual(talk)
    expect(branch.segments.at(-1)!.count).toBe(talk.length)
  })

  it.each<[string, string[][]]>([
    // What each compaction summarised: the CLI's request for the summary held just this.
    ['rewind-compact', [['say alpha', 'reply-none']]],
    ['command-compact', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo'], []]],
    ['tail-compact', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo'], ['say charlie', 'reply-none']]],
    ['rewind-summarize-to', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo']]],
    ['then-compact', [['say alpha', 'reply-none', 'say delta', 'reply-delta']]],
    ['notice-compact', [['say alpha', 'reply', 'say bravo', 'reply', 'say charlie', 'reply', 'say delta', 'reply']]],
    // /branch wrote bravo's reply behind the summary, where the CLI holds it.
    ['compact-branch-compact', [['say alpha', 'reply-alpha', 'say bravo'], ['reply-bravo', 'say charlie', 'reply-charlie', 'say delta', 'reply-delta']]],
    // Nothing was left here.
    ['summarize-from', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo', 'say charlie', 'reply-charlie']]],
    ['summarize-to', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo', 'say charlie', 'reply-charlie']]],
    // The journal does not say that charlie was left before the summary.
    ['rewind-summarize-from', [['say alpha', 'reply-none', 'say bravo', 'reply-bravo', 'say charlie', 'reply-charlie']]],
  ])('%s: the older parts', (name, parts) => {
    const rows = recorded(name)
    const branch = read(rows)
    expect(parts.map((_, k) => said(rows, branch, k))).toEqual(parts)
    expect(branch.segments.slice(0, -1).map((segment) => segment.count)).toEqual(parts.map((part) => part.length))
  })

  it('reads the same after a stop and a resume at any row', () => {
    for (const name of Object.keys(cases)) {
      const rows = recorded(name)
      const whole = read(rows)
      for (let cut = 0; cut <= rows.length; cut++) {
        const next = BranchSegments.resume(JSON.parse(JSON.stringify(read(rows.slice(0, cut)).checkpoint())))
        rows.slice(cut).forEach((row, i) => { next.add(row, cut + i) })
        expect([next.segments, next.left], `${name} cut at ${String(cut)}`).toEqual([whole.segments, whole.left])
      }
    }
  })
})

const compacted = [prompt('one', null), reply('a1', 'one'), prompt('two', 'a1'), reply('a2', 'two'), boundary('cut', 'a2'), prompt('three', 'cut')]

it('a service or helper row with an old parent is not a rewind', () => {
  const late = [
    { type: 'system', uuid: 'late', parentUuid: 'a1' },
    { type: 'attachment', uuid: 'hook', parentUuid: 'a1' },
    { ...prompt('child', 'a1'), isSidechain: true },
    { ...prompt('stub', 'a1'), __streaming: true },
  ]
  for (const row of late) {
    // Not even when the next message was sent after that row.
    const branch = read([...compacted, row, prompt('next', row.uuid)])
    expect(branch.left).toEqual([])
    expect(branch.segments).toHaveLength(2)
  }
})

it('a command run right after the rewind stays with what follows it', () => {
  const caveat = { ...prompt('caveat', 'a1'), isMeta: true, message: { content: '<local-command-caveat>x</local-command-caveat>' } }
  const branch = read([...compacted, caveat, prompt('kept', 'caveat')])
  expect(branch.left).toEqual([[2, 6]])
  expect(branch.segments).toEqual([{ at: 0, count: 2 }])
})

it('a second copy of the same rows is not a rewind', () => {
  expect(read([...compacted, ...compacted.slice(0, 4), prompt('next', 'three')]).left).toEqual([])
  const kept = prompt('kept', 'a1')
  expect(read([...compacted, kept, reply('a4', 'kept'), kept, prompt('next', 'a4')]).left).toEqual([[2, 6]])
})

describe('a compaction', () => {
  const again = (end?: string): BranchRow => ({ ...boundary('cut2', 'x'), logicalParentUuid: end })
  it('right after a rewind leaves what the rewind left', () => {
    const rows = [...compacted, reply('a3', 'three')]
    // To before the first compaction, then to after it. The replies have no text and do not count.
    expect(read([...rows, again('a1')])).toMatchObject({ left: [[2, 7]], segments: [{ at: 0, count: 1 }, { at: 7 }] })
    expect(read([...rows, prompt('four', 'a3'), again('a3')])).toMatchObject({ left: [[7, 8]], segments: [{ at: 0 }, { at: 4, count: 1 }, { at: 8 }] })
  })

  it('after another command that followed the rewind leaves the same', () => {
    const caveat = { ...prompt('caveat', 'a1'), isMeta: true, message: { content: '<local-command-caveat>x</local-command-caveat>' } }
    const output = { ...prompt('output', 'caveat'), message: { content: '<local-command-stdout>x</local-command-stdout>' } }
    expect(read([...compacted, caveat, output, again('output')]).left).toEqual([[2, 6]])
  })

  it('without a rewind leaves nothing', () => {
    const rows = [...compacted, reply('a3', 'three')]
    for (const end of ['a3', undefined, 'not in the file']) {
      expect(read([...rows, again(end)])).toMatchObject({ left: [], segments: [{ at: 0, count: 2 }, { at: 4, count: 1 }, { at: 7 }] })
    }
  })

  it('can be gone back behind after it followed a rewind', () => {
    const rows = [...compacted, again('a1'), prompt('four', 'cut2'), prompt('five', 'a1')]
    expect(read(rows)).toMatchObject({ left: [[2, 8]], segments: [{ at: 0, count: 2 }] })
  })

  it('read twice is one', () => {
    const rows = [...compacted, reply('a3', 'three')]
    expect(read([...rows, ...rows.slice(4)]).left).toEqual([])
  })
})

it('a boundary without a time splits nothing', () => {
  expect(read([prompt('one', null), { ...boundary('cut', 'one'), timestamp: undefined }, prompt('two', 'cut')]).segments).toHaveLength(1)
})

it('a rewind inside one segment leaves the same kind of range', () => {
  const branch = read([prompt('one', null), reply('a1', 'one'), prompt('old', 'a1'), reply('a2', 'old'), prompt('kept', 'a1')])
  expect(branch.left).toEqual([[2, 4]])
  expect(branch.segments).toEqual([{ at: 0, count: 2 }])
})

it('keeps one place per message, however many rows a turn has', () => {
  const rows: BranchRow[] = [prompt('p0', null)]
  for (let turn = 1; turn <= 20; turn++) {
    for (let step = 0; step < 100; step++) rows.push(reply(`r${String(turn)}-${String(step)}`, rows.at(-1)!.uuid!))
    rows.push(prompt(`p${String(turn)}`, rows.at(-1)!.uuid!))
  }
  expect(read(rows).checkpoint().points).toHaveLength(21)
})

describe('the rows to show', () => {
  it('drops what a rewind left when the row it returned to is not loaded', () => {
    const rows = [reply('a2', 'two'), prompt('three', 'a2'), reply('a3', 'three'), prompt('kept', 'a1'), reply('a4', 'kept')]
    expect(branchView(rows, new Set(['a2', 'three', 'a3'])).active).toEqual(new Set(['kept', 'a4']))
  })

  it('never drops the newest reply and what led to it', () => {
    const rows = [prompt('one', null), reply('a1', 'one')]
    expect(branchView(rows, new Set(['one', 'a1'])).active).toEqual(new Set(['one', 'a1']))
  })

  it('follows a link to a row that was folded into another one', () => {
    const folded = { ...reply('a1-last', 'one'), __uuids: ['a1-first', 'a1-last'] }
    const rows = [prompt('one', null), folded, prompt('old', 'a1-last'), prompt('kept', 'a1-last'), reply('mid', 'kept'),
      { ...reply('end', 'mid'), __uuids: ['tool', 'end'] }, reply('last', 'tool')]
    expect(branchView(rows).active).toEqual(new Set(['one', 'a1-last', 'kept', 'mid', 'end', 'last']))
  })
})