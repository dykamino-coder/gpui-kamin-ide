import { it, expect } from 'vitest'
import fs from 'node:fs'
import { join } from 'node:path'
import { interruptedTurn } from './restart-notice'
import { tmp, line, read, sessionAt, visible, prose } from './interrupted-preview.test-support'
import { AntigravityTranscript } from './antigravity-transcript'
import { previewStream } from './stream-delivery'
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
