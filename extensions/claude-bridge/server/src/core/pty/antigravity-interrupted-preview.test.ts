import { it, expect } from 'vitest'
import fs from 'node:fs'
import { join } from 'node:path'
import { interruptedTurn } from './restart-notice'
import { tmp, line, read, sessionAt, visible, prose } from './interrupted-preview.test-support'
import { AntigravityTranscript } from './antigravity-transcript'
import { previewStream, replayStreams } from './stream-delivery'
const question = line({ type: 'USER_INPUT', step_index: 2, status: 'DONE', content: 'A question' })
const step = (index: number, status: string, content: string, extra = {}) =>
  line({
    type: 'PLANNER_RESPONSE',
    source: 'MODEL',
    step_index: index,
    created_at: '2026-12-01T00:00:00Z',
    status,
    content,
    ...extra,
  })
for (const mode of [
  'complete',
  'cleared',
  'same',
  'late-tools',
  'before-exit',
  'rewrite',
  'db',
  'cleared-before',
  'grow',
  'new-turn',
]) {
  it('Antigravity ' + mode, () => {
    const dir = tmp(),
      input = join(dir, 'in.jsonl'),
      out = join(dir, 'out.jsonl'),
      s = sessionAt(dir, out),
      diag: string[] = []
    const start = () => new AntigravityTranscript(input, out, 'native', (m) => diag.push(m))
    const tr = start()

    tr.streaming = (e, i) => previewStream(s, e, i)
    fs.writeFileSync(input, question + (mode === 'db' ? '' : step(3, 'GENERATING', 'early')))
    tr.drain()
    if (mode === 'db') tr.preview({ step_index: 3, content: 'early', thinking: '' })
    const save = interruptedTurn(s, 'chat_closed', true)!
    const final = step(
      3,
      mode.startsWith('cleared') ? 'CLEARED' : 'DONE',
      mode === 'same' ? 'early' : 'early plus later',
      mode === 'late-tools' ? { tool_calls: [{ id: 't', name: 'sample', args: { item: 'pencil' } }] } : {},
    )
    if (mode === 'grow') {
      fs.appendFileSync(input, step(3, 'GENERATING', 'early plus'))
      tr.drain()
    }
    const before = mode === 'before-exit' || mode === 'cleared-before'
    if (before) {
      fs.appendFileSync(input, final)
      tr.drain()
    }
    const original = fs.readFileSync(out)
    save()
    expect(fs.readFileSync(out)).toEqual(original)
    if (!before) expect(prose(visible(out))).toBe('early')
    if (mode === 'rewrite') fs.writeFileSync(input, question + final)
    else if (mode === 'new-turn')
      fs.appendFileSync(input, line({ type: 'USER_INPUT', step_index: 3, status: 'DONE', content: 'fresh' }))
    else if (!before) fs.appendFileSync(input, final)
    if (mode === 'late-tools')
      fs.appendFileSync(input, line({ type: 'MCP_TOOL', step_index: 4, status: 'DONE', content: 'sample result' }))
    const resumed = start()
    resumed.drain()
    start().drain()

    expect(prose(visible(out))).toBe(
      mode.startsWith('cleared') || mode === 'new-turn' ? '' : mode === 'same' ? 'early' : 'early plus later',
    )
    expect(visible(out).every((r) => !('projectionGuard' in r))).toBe(true)
    if (mode === 'late-tools') {
      expect(read(out).find((r) => r.type === 'assistant')?.message?.content).toContainEqual(
        expect.objectContaining({ type: 'tool_use', name: 'sample', input: { item: 'pencil' } }),
      )
    }
  })
}

it.each(['before', 'between', 'after', 'db', 'thinking', 'cleared', 'reuse', 'normal'])(
  'keeps a planner reply with its own input: %s',
  (mode) => {
    const dir = tmp(),
      input = join(dir, 'in.jsonl'),
      out = join(dir, 'out.jsonl'),
      s = sessionAt(dir, out)
    const startTr = () => new AntigravityTranscript(input, out, 'native', () => {})
    const tr = startTr()
    tr.streaming = (e, i) => previewStream(s, e, i)
    const user = (step_index: number, content: string) =>
      line({ type: 'USER_INPUT', step_index, status: 'DONE', content })
    fs.writeFileSync(input, user(2, 'ONE') + (mode === 'db' ? '' : step(3, 'GENERATING', 'reply to ONE')))
    tr.drain()
    if (mode === 'db') tr.preview({ step_index: 3, content: 'reply to ONE', thinking: '' })
    function next() {
      fs.appendFileSync(
        input,
        (mode === 'cleared' ? step(3, 'CLEARED', '') : '') +
          user(mode === 'reuse' ? 3 : 4, 'TWO') +
          (mode === 'thinking' ? step(5, 'GENERATING', '', { thinking: 'hmm' }) : ''),
      )
      tr.drain()
    }
    if (!['between', 'after', 'normal'].includes(mode)) next()
    const save = interruptedTurn(s, 'app_closed', true)!
    if (mode === 'between') next()
    const before = fs.readFileSync(out)
    save()
    expect(fs.readFileSync(out)).toEqual(before)
    if (mode === 'after') next()
    function check() {
      const rows = visible(out)
      const prompts = rows.filter((r) => r.type === 'user')
      expect(prompts).toHaveLength(mode === 'normal' ? 1 : 2)
      expect(prose(rows)).toBe(['after', 'normal'].includes(mode) ? 'reply to ONE' : '')
      const cut = rows.find((r) => r.subtype === 'turn_interrupted')
      expect(cut).toBeDefined()
      if (['before', 'between', 'db', 'after'].includes(mode)) {
        expect(cut?.parentUuid).toBe(prompts[0]?.uuid)
        expect(rows.indexOf(cut!)).toBeLessThan(rows.indexOf(prompts[1]!))
        expect(cut?.retry).toBeUndefined()
      }
    }
    check()
    startTr().drain()
    check()
  },
)

it('does not replay the first unanswered planner step after a new input and socket change', () => {
  const dir = tmp(),
    file = join(dir, 'input.jsonl'),
    out = join(dir, 'chat.jsonl'),
    session = sessionAt(dir, out)
  const tr = new AntigravityTranscript(file, out, 'native', () => {})
  const sent: string[] = []
  session.ws!.send = ((data: string) => {
    sent.push(data)
  }) as NonNullable<typeof session.ws>['send']
  tr.streaming = (e, i) => previewStream(session, e, i)
  fs.writeFileSync(file, question + step(3, 'GENERATING', 'old answer'))
  tr.drain()
  expect(sent.join('')).toContain('old answer')
  expect(sent.join('')).not.toContain('previewQuestion')
  sent.length = 0
  fs.appendFileSync(file, line({ type: 'USER_INPUT', step_index: 4, status: 'DONE', content: 'TWO' }))
  tr.drain()
  tr.preview({ step_index: 3, content: 'late old answer', thinking: '' })
  replayStreams(session)
  expect(sent).toEqual([])
})

it('rejects an older planner snapshot even when only the committed ledger survived', () => {
  const dir = tmp()
  const input = join(dir, 'input.jsonl')
  const out = join(dir, 'out.jsonl')
  const create = () => new AntigravityTranscript(input, out, 'native', () => {})
  fs.writeFileSync(input, question + line({ type: 'USER_INPUT', step_index: 4, status: 'DONE', content: 'TWO' }))
  create().drain()
  const fresh = create()
  const seen: number[] = []
  fresh.streaming = (_entry, index) => {
    seen.push(index)
  }
  fresh.preview({ step_index: 3, content: 'late old answer', thinking: '' })
  fresh.preview({ step_index: 5, content: 'current answer', thinking: '' })
  expect(seen).toEqual([5])
})
