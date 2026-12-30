import { root, rows, chat, stepLine } from './antigravity-test-env.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { previewStream, replayStreams } from './stream-delivery'
import { AntigravityTranscript } from './antigravity-transcript'

describe('Antigravity transcript projection', () => {
  it.each(['projection', 'steps', 'cursor'])('preserves a damaged %s rather than resetting its history', (damaged) => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const file = damaged === 'projection' ? output : `${output}.${damaged}`
    fs.writeFileSync(output, '')
    fs.writeFileSync(file, 'damaged history')
    expect(() => new AntigravityTranscript(input, output, 'native', () => {})).toThrow()
    expect(fs.readFileSync(file, 'utf8')).toBe('damaged history')
  })

  it.each(['native DB', 'journal'] as const)(
    'streams growing %s snapshots once and stores one final answer',
    (source) => {
      const input = path.join(root, 'stream.jsonl'),
        output = path.join(root, 'projected.jsonl')
      const mapper = new AntigravityTranscript(input, output, 'native', vi.fn())
      const streaming = vi.fn()
      const send = vi.fn()
      const session = { id: 'live', ws: { readyState: 1, bufferedAmount: 0, send } } as unknown as PtySession
      mapper.streaming = (entry) => {
        streaming(entry)
        return previewStream(session, entry)
      }
      mapper.thinking = () => ({ thinkingDurationMs: 6399.529872, thinkingExpanded: false })
      for (const content of ['Hello', 'Hello', 'Hello world']) {
        if (source === 'native DB') mapper.preview({ step_index: 3, content, thinking: 'Native thought' })
        else {
          fs.appendFileSync(
            input,
            stepLine('PLANNER_RESPONSE', { step_index: 3, status: 'GENERATING', content, thinking: 'Native thought' }),
          )
          mapper.drain()
        }
      }
      expect(streaming).toHaveBeenCalledTimes(2)
      send.mockClear()
      replayStreams(session)
      expect(send).toHaveBeenCalledTimes(1)
      expect(send.mock.calls[0]![0]).toContain('Hello world')
      expect(rows(output)).toEqual([])
      fs.appendFileSync(
        input,
        stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'Hello world', thinking: 'Native thought' }),
      )
      mapper.drain()
      send.mockClear()
      replayStreams(session)
      expect(send).not.toHaveBeenCalled()
      const final = rows(output).filter((entry) => entry.type === 'assistant')
      expect(final).toHaveLength(1)
      expect(streaming.mock.calls.map(([entry]) => entry.message.id)).toEqual([
        final[0].message.id,
        final[0].message.id,
      ])
      expect(streaming.mock.calls[0]![0].uuid).not.toBe(final[0].uuid)
      expect(final[0]).toMatchObject({ thinkingDurationMs: 6399.529872, thinkingExpanded: false })
      fs.appendFileSync(input, stepLine('PLANNER_RESPONSE', { step_index: 3, status: 'GENERATING', content: 'stale' }))
      mapper.drain()
      expect(streaming).toHaveBeenCalledTimes(2)
      mapper.preview({ step_index: 3, content: 'stale DB snapshot', thinking: '' })
      expect(streaming).toHaveBeenCalledTimes(2)
      new AntigravityTranscript(input, output, 'native', vi.fn()).drain()
      expect(rows(output)).toHaveLength(1)
    },
  )

  it('keeps split UTF-8, reports broken lines and resumes from the committed offset with pending calls', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    const diagnostic = vi.fn()
    const mapper = new AntigravityTranscript(input, output, 'native', diagnostic)
    const line = Buffer.from(stepLine('PLANNER_RESPONSE', { content: 'Привет', tool_calls: [{ name: 'x', args: {} }] }))
    fs.writeFileSync(input, line.subarray(0, line.length - 4))
    mapper.drain()
    expect(rows(output)).toEqual([])
    fs.appendFileSync(input, line.subarray(line.length - 4))
    fs.appendFileSync(input, '{"new_google_event":true}\ninvalid\n')
    mapper.drain()
    expect(rows(output)[0].message.content[0]).toEqual({ type: 'text', text: 'Привет' })
    expect(diagnostic).toHaveBeenCalledTimes(2)
    const resumed = new AntigravityTranscript(input, output, 'native', diagnostic)
    resumed.drain()
    expect(resumed.bytesRead).toBe(0)
    fs.appendFileSync(input, stepLine('MCP_TOOL', { content: 'result' }))
    resumed.drain()
    const out = rows(output)
    expect(out).toHaveLength(2)
    expect(out[1].message.content[0]).toMatchObject({ tool_use_id: out[0].message.content[1].id, content: 'result' })
    expect(out[1].parentUuid).toBe(out[0].uuid)
  })

  it('shows a turn error once whether the CLI wrote it as a step or only the Stop hook reported it', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'a' }) + stepLine('ERROR_MESSAGE', { error: 'quota' }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.note('error', 'error', 'quota from hook')
    fs.appendFileSync(input, stepLine('USER_INPUT', { content: 'b' }))
    mapper.note('error', 'error', 'second turn error')
    expect(
      rows(output)
        .filter((r) => r.level === 'error')
        .map((r) => r.content),
    ).toEqual(['quota', 'second turn error'])
  })

  it('shows a turn error and an interruption once when the hook reports them before the step', () => {
    const input = path.join(root, 'transcript.jsonl'),
      output = path.join(root, 'projected.jsonl')
    fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'a' }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    mapper.note('error', 'error', 'quota from hook')
    fs.appendFileSync(input, stepLine('ERROR_MESSAGE', { error: 'quota' }))
    mapper.drain()
    mapper.turnStarted()
    mapper.note('canceled', 'info', 'Interrupted by user', true)
    fs.appendFileSync(input, stepLine('PLANNER_RESPONSE', { status: 'CANCELED', content: 'partial' }))
    mapper.drain()
    mapper.turnStarted()
    mapper.note('error', 'error', 'next turn error')
    const notes = rows(output).filter((r) => r.type === 'system' && r.subtype !== 'api_usage')
    expect(notes.map((r) => [r.level, r.content, r.interruptedByUser ?? false])).toEqual([
      ['error', 'quota from hook', false],
      ['info', 'Interrupted by user', true],
      ['error', 'next turn error', false],
    ])
  })

  it('measures throughput and memory on 30,000 records without retaining the log', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const count = 30000
    fs.writeFileSync(
      input,
      Array.from({ length: count }, () => stepLine('PLANNER_RESPONSE', { content: 'bounded synthetic message' })).join(
        '',
      ),
    )
    const mapper = new AntigravityTranscript(input, output, 'benchmark', () => {})
    const before = process.memoryUsage().heapUsed
    const start = performance.now()
    // One pass reads at most 4 MiB; the watcher drains again on the next change.
    while (mapper.bytesRead < fs.statSync(input).size) mapper.drain()
    const elapsed = performance.now() - start
    const memory = Math.max(0, process.memoryUsage().heapUsed - before)
    console.info(`Antigravity mapper: ${Math.round(count / (elapsed / 1000))} records/s; heap delta ${memory} bytes`)
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
    expect(memory).toBeLessThan(64 * 1024 * 1024)
    expect(elapsed).toBeLessThan(30000)
    expect(rows(output)).toHaveLength(count)
    mapper.drain()
    expect(mapper.bytesRead).toBe(fs.statSync(input).size)
  }, 40000)

  it.each([1100000, 4500000])('keeps a valid %i-byte native answer across bounded drain passes', (size) => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const answer = 'a'.repeat(size)
    fs.writeFileSync(input, stepLine('PLANNER_RESPONSE', { content: answer }))
    const mapper = new AntigravityTranscript(input, output, 'native', () => {})
    for (let i = 0; i < 4 && !mapper.caughtUp; i++) mapper.drain()
    expect(chat(output).map((row) => row.message.content[0].text)).toEqual([answer])
  })

  it.each(['missing', 'removed', 'truncated', 'partial'] as const)(
    'does not report an unread %s source as caught up',
    (state) => {
      const input = path.join(root, 'native.jsonl'),
        output = path.join(root, 'projection.jsonl')
      if (state !== 'missing') fs.writeFileSync(input, stepLine('USER_INPUT', { content: 'before' }))
      const mapper = new AntigravityTranscript(input, output, 'native', () => {})
      mapper.drain()
      if (state === 'removed') fs.unlinkSync(input)
      if (state === 'truncated') fs.truncateSync(input)
      if (state === 'partial') {
        fs.appendFileSync(input, '{"step')
        mapper.drain()
      }
      expect(mapper.caughtUp).toBe(false)
    },
  )

  it('skips malformed records and recovers the last checkpoint after a torn output', () => {
    const input = path.join(root, 'native.jsonl'),
      output = path.join(root, 'projection.jsonl')
    const diagnostic = vi.fn()
    fs.writeFileSync(input, 'x'.repeat(1100000) + '\n' + stepLine('USER_INPUT', { content: 'ok' }))
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(diagnostic).toHaveBeenCalledWith('invalid JSON')
    const original = fs.readFileSync(output, 'utf8')
    fs.appendFileSync(output, '{crash')
    new AntigravityTranscript(input, output, 'native', diagnostic).drain()
    expect(fs.readFileSync(output, 'utf8')).toBe(original)
  })
})

it('keeps an unfinished planner response once across reopen without exposing thinking', () => {
  const input = path.join(root, 'cut.jsonl')
  const output = path.join(root, 'cut-out.jsonl')
  const mapper = new AntigravityTranscript(input, output, 'native', vi.fn())
  const shown = new Map()
  mapper.streaming = (entry) => {
    shown.set(entry.message!.id, { blocks: new Map([[0, 'Words']]), timestamp: new Date().toISOString() })
  }
  mapper.preview({ step_index: 3, content: 'Words', thinking: 'private' })
  expect(mapper.interrupted(shown)).toHaveLength(1)
  const reopened = new AntigravityTranscript(input, output, 'native', vi.fn())
  fs.writeFileSync(input, stepLine('PLANNER_RESPONSE', { step_index: 3, content: 'Words' }))
  reopened.drain()
  expect(rows(output)).toHaveLength(1)
  expect(rows(output)[0].message.content).toEqual([{ type: 'text', text: 'Words' }])
})
