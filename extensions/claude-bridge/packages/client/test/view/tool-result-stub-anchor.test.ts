// The freeze fix: during streaming, the trailing assistant stub is REPLACED with
// a fresh object on every content_block boundary. The tool-result map (a fold of
// USER tool_result entries) doesn't depend on that stub at all — but the old
// fast-path anchored on the literal last entry, so each boundary failed the
// identity check and rebuilt the ENTIRE map (hundreds of MB of tool-output text
// on a real session → the main-thread freeze). Anchoring on the last COMMITTED
// entry makes a stub swap reuse the map.
import { describe, it, expect, beforeEach } from 'vitest'
import { foldToolResultsInto, buildToolResultMap, RenderModels, type ChatRow } from '../../chat-view.js'

const models = new RenderModels()
const getRenderModel = models.get.bind(models)
const getToolResults = models.results.get.bind(models.results)
const dropToolResults = models.results.drop.bind(models.results)

type Rec = ChatRow

const userResult = (id: string, text: string): Rec =>
  ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: text }] } } as unknown as Rec)
// A fresh stub object each call — this is what a streaming boundary produces.
const stub = (msgId: string, text: string): Rec =>
  ({ type: 'assistant', __streaming: true, message: { id: msgId, content: [{ type: 'text', text }] } } as unknown as Rec)

const TAB = 't'

describe('tool-result map — committed anchor across streaming boundaries', () => {
  beforeEach(() => dropToolResults(TAB))

  it('keeps an archived segment cached while the newer answer streams', () => {
    const history = [userResult('r1', 'first'), userResult('r2', 'second')]
    const segments = [{ from: 0, to: 2 }, { from: 2, to: 3 }]
    const view = (text: string, index: number) =>
      getRenderModel(TAB, [...history, stub('m', text)], segments, index, 1)
    const archived = view('a', 0)
    const live = view('a', 1)
    expect(view('abc', 0)).toBe(archived)
    expect(view('abc', 1)).toBe(live)
    expect(live.visibleMerged.at(-1)?.message?.content).toEqual([{ type: 'text', text: 'abc' }])
  })

  it('uses one result map across segments after other tabs evict this tab', () => {
    const rows = [userResult('a', 'read'), userResult('b', 'grep')]
    const segments = [{ from: 0, to: 1 }, { from: 1, to: 2 }]
    const first = getRenderModel(TAB, rows, segments, 0, 2)
    for (const id of ['other1', 'other2', 'other3']) getToolResults(id, rows, 1)
    const second = getRenderModel(TAB, rows, segments, 1, 2)
    expect(second.toolResults).not.toBe(first.toolResults)
    expect(getRenderModel(TAB, rows, segments, 0, 2).toolResults).toBe(second.toolResults)
  })

  it('reuses the SAME map object when only the trailing stub is replaced', () => {
    const committed = [userResult('r1', 'read A'), userResult('r2', 'grep B')]
    let ver = 1
    const first = getToolResults(TAB, [...committed, stub('m1', 'Hel')], ver).map
    expect(first?.size).toBe(2)

    // Three content_block boundaries: each bumps structureVersion AND swaps the
    // stub for a NEW object. The old code rebuilt the map each time; now it must
    // hand back the identical map instance — proof no rebuild happened.
    for (const text of ['Hell', 'Hello', 'Hello world']) {
      const m = getToolResults(TAB, [...committed, stub('m1', text)], ++ver).map
      expect(m).toBe(first) // same object — not rebuilt
    }
  })

  it('still folds a NEW committed tool_result that lands after the stub finalizes', () => {
    const committed = [userResult('r1', 'read A')]
    let ver = 1
    getToolResults(TAB, [...committed, stub('m1', 'working')], ver)
    // The turn finalizes: the stub becomes a committed assistant entry and a new
    // user tool_result arrives; a fresh stub starts the next turn.
    const grown = [
      ...committed,
      { type: 'assistant', message: { id: 'm1', content: [{ type: 'text', text: 'done' }] } } as unknown as Rec,
      userResult('r2', 'wrote C'),
      stub('m2', 'next'),
    ]
    const m = getToolResults(TAB, grown, ++ver).map
    expect(m?.size).toBe(2)
    expect(m?.get('r2')?.content).toBe('wrote C') // the new result was folded in
    expect(m?.get('r1')?.content).toBe('read A') // and the old one survived
  })

  it('accounts for growing and shrinking replacements on the append path', () => {
    const entries = [userResult('r0', 'anchor'), userResult('r1', 'short')]
    const first = getToolResults(TAB, entries, 1)
    const map = first.map
    for (const replacement of ['a much longer replacement result', 'x']) {
      entries.push(userResult('r1', replacement))
      const next = getToolResults(TAB, entries, entries.length)
      expect(next.map).toBe(map)
      expect(next.map?.get('r1')?.content).toBe(replacement)
      expect(next.totalChars).toBe('anchor'.length + replacement.length)
    }
  })

  it('foldToolResultsInto reports whether it mutated the map', () => {
    const map = buildToolResultMap([userResult('r1', 'aaa')])
    // Re-folding the SAME entry changes nothing → false (no spurious invalidation).
    expect(foldToolResultsInto(map, [userResult('r1', 'aaa')])).toBe(false)
    // Overwriting with different text → true even though size is unchanged.
    expect(foldToolResultsInto(map, [userResult('r1', 'bbbb')])).toBe(true)
    expect(map.get('r1')?.content).toBe('bbbb')
    // A brand-new id → true.
    expect(foldToolResultsInto(map, [userResult('r2', 'c')])).toBe(true)
  })

  it('a reorder/prepend (committed anchor object moves) still triggers a rebuild', () => {
    const committed = [userResult('r1', 'a'), userResult('r2', 'b')]
    let ver = 1
    const before = getToolResults(TAB, committed, ver).map
    // Prepend an older page — the anchor at builtUpTo-1 is now a different object.
    const prepended = [userResult('r0', 'older'), ...committed]
    const after = getToolResults(TAB, prepended, ++ver).map
    expect(after).not.toBe(before) // rebuilt (correctly — the prefix changed)
    expect(after?.size).toBe(3)
    expect(after?.get('r0')?.content).toBe('older')
  })
})

it('invalidates rendered rows on equal-length overwrites and error-only changes', () => {
  const tab = 'equal-length-overwrite'
  const entries = [userResult('call', 'PASS')]
  const version = () => getRenderModel(tab, entries, [], 0, entries.length).ver
  const original = version()
  entries.push(userResult('call', 'FAIL'))
  const overwritten = version()
  expect(overwritten).not.toBe(original)
  const failed = userResult('call', 'FAIL')
  const blocks = failed.message!.content as Array<{ is_error?: boolean }>
  blocks[0]!.is_error = true
  entries.push(failed)
  const error = version()
  expect(error).not.toBe(overwritten)
  entries.push(failed)
  expect(version()).toBe(error)
})
