import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, describe, expect, it } from 'vitest'
import { UnifiedLog, readLogEntries } from '../conversation/unified-log'
import type { AcpEvent } from './events'
import { AcpTranscriptRecorder } from './transcript-recorder'

v8.setFlagsFromString('--expose_gc')
const gc = vm.runInNewContext('gc') as () => void

const dirs: string[] = []
function tempFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-transcript-'))
  dirs.push(dir)
  return path.join(dir, 'segment.jsonl')
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  UnifiedLog.resetForTests()
})

const S = 'sess_1'
const live = { sessionId: S, replay: false }
const text = (t: string) => ({ type: 'text' as const, text: t })
const nextTick = () => new Promise((resolve) => setImmediate(resolve))
const lines = (file: string) => readLogEntries(file).map((i) => i.entry as Record<string, any>)

function turn(recorder: AcpTranscriptRecorder, prompt: string, answer: string): void {
  recorder.prompt(S, [text(prompt)])
  const events: AcpEvent[] = [
    { ...live, kind: 'thought', content: text('thinking') },
    {
      ...live,
      kind: 'tool.started',
      toolCallId: 'call_1',
      title: 'Read notes',
      toolKind: 'read',
      status: 'pending',
      input: { path: 'n' },
    },
    {
      ...live,
      kind: 'tool.updated',
      toolCallId: 'call_1',
      status: 'completed',
      content: [{ type: 'content', content: text('notes') }],
    },
    { ...live, kind: 'plan', entries: [{ content: 'answer', priority: 'high', status: 'completed' }] },
    { ...live, kind: 'message', role: 'agent', content: text(answer.slice(0, 3)) },
    { ...live, kind: 'message', role: 'agent', content: text(answer.slice(3)) },
    { kind: 'turn.ended', sessionId: S, stopReason: 'end_turn' },
  ]
  for (const e of events) recorder.onEvent(e)
}

describe('AcpTranscriptRecorder', () => {
  it('writes a turn as one linked chain in the codex entry shape, in one write per burst', async () => {
    const file = tempFile()
    const recorder = new AcpTranscriptRecorder({ file, engine: 'acp-test', cwd: '/w' })
    turn(recorder, 'hi', 'hello')
    expect(fs.existsSync(file)).toBe(false) // nothing written synchronously
    await nextTick()
    expect(recorder.writes).toBe(1)
    const entries = lines(file)
    expect(entries.map((e) => [e.type, e.message?.content?.[0]?.type ?? typeof e.message?.content])).toEqual([
      ['user', 'string'],
      ['assistant', 'thinking'],
      ['assistant', 'tool_use'],
      ['user', 'tool_result'],
      ['assistant', 'tool_use'],
      ['user', 'tool_result'],
      ['assistant', 'text'],
    ])
    entries.forEach((e, i) => expect(e.parentUuid).toBe(i === 0 ? null : entries[i - 1]!.uuid))
    expect(entries.every((e) => e.engine === 'acp-test' && e.sessionId === S && e.cwd === '/w')).toBe(true)
    expect(entries[2]!.message.content[0]).toMatchObject({ name: 'read', input: { path: 'n' } })
    expect(entries[4]!.message.content[0]).toMatchObject({
      name: 'TodoWrite',
      input: { todos: [{ content: 'answer', status: 'completed' }] },
    })
    expect(entries[6]!.message.content).toEqual([{ type: 'text', text: 'hello' }])
    recorder.close()
  })

  it('continues the chain after a restart and does not write replayed history twice', async () => {
    const file = tempFile()
    const first = new AcpTranscriptRecorder({ file, engine: 'acp-test' })
    turn(first, 'one', 'first answer')
    first.close()
    const before = lines(file)

    // A new process loads the session: the agent replays it, then a live turn follows.
    const second = new AcpTranscriptRecorder({ file, engine: 'acp-test' })
    const replay = { sessionId: S, replay: true }
    second.onEvent({ ...replay, kind: 'message', role: 'user', content: text('one') })
    second.onEvent({ ...replay, kind: 'message', role: 'agent', content: text('first answer') })
    turn(second, 'two', 'second answer')
    second.close()
    const after = lines(file)
    const added = after.slice(before.length)
    expect(added[0]).toMatchObject({ type: 'user', message: { content: 'two' }, parentUuid: before.at(-1)!.uuid })
    expect(after.filter((e) => e.message?.content === 'one')).toHaveLength(1)
    expect(new Set(after.map((e) => e.uuid)).size).toBe(after.length)

    // The pump's target accepts the segment unchanged: every entry, one chain.
    const log = new UnifiedLog(path.join(path.dirname(file), 'unified.jsonl'))
    log.beginSegment()
    log.append(after as never)
    expect(lines(log.file)).toHaveLength(after.length)
  })

  it('records replayed history into an empty transcript (a session created elsewhere)', () => {
    const file = tempFile()
    const recorder = new AcpTranscriptRecorder({ file, engine: 'acp-test' })
    const replay = { sessionId: S, replay: true }
    recorder.onEvent({ ...replay, kind: 'message', role: 'user', content: text('q') })
    recorder.onEvent({ ...replay, kind: 'message', role: 'agent', content: text('a') })
    recorder.onEvent({ kind: 'turn.ended', sessionId: S, stopReason: 'end_turn' })
    recorder.close()
    expect(lines(file).map((e) => [e.type, e.message?.content])).toEqual([
      ['user', 'q'],
      ['assistant', [{ type: 'text', text: 'a' }]],
    ])
  })

  it('maps a large stream fast, in few writes, at a flat heap', async () => {
    const file = tempFile()
    const recorder = new AcpTranscriptRecorder({ file, engine: 'acp-test' })
    const turns = 2_000
    const chunksPerMessage = 50
    let events = 0
    const heap: number[] = []
    const started = performance.now()
    for (let t = 0; t < turns; t++) {
      recorder.prompt(S, [text(`q${t}`)])
      recorder.onEvent({
        ...live,
        kind: 'tool.started',
        toolCallId: `c${t}`,
        title: 'Run',
        toolKind: 'execute',
        status: 'pending',
        input: { cmd: 'ls' },
      })
      recorder.onEvent({
        ...live,
        kind: 'tool.updated',
        toolCallId: `c${t}`,
        status: 'completed',
        content: [{ type: 'content', content: text('out') }],
      })
      for (let c = 0; c < chunksPerMessage; c++) {
        recorder.onEvent({ ...live, kind: 'message', role: 'agent', content: text('0123456789abcdef0123456789abcdef') })
      }
      recorder.onEvent({ kind: 'turn.ended', sessionId: S, stopReason: 'end_turn' })
      events += 3 + chunksPerMessage
      if (t % 250 === 249) {
        // A burst ends: the event loop turns, the batch is written.
        await new Promise((resolve) => setImmediate(resolve))
        gc()
        heap.push(process.memoryUsage().heapUsed)
      }
    }
    recorder.close()
    const seconds = (performance.now() - started) / 1000
    const written = lines(file).length
    expect(written).toBe(turns * 4) // user, tool_use, tool_result, text
    const growthMb = (Math.max(...heap) - heap[0]!) / 2 ** 20
    console.log(
      `ACP transcript: ${events} events → ${written} entries in ${seconds.toFixed(2)} s = ` +
        `${Math.round(events / seconds)} events/s, ${Math.round(written / seconds)} entries/s, ` +
        `${recorder.writes} writes; heap MB ${heap.map((h) => (h / 2 ** 20).toFixed(1)).join(' ')}; growth ${growthMb.toFixed(1)} MB`,
    )
    expect(recorder.writes).toBeLessThanOrEqual(64)
    expect(growthMb).toBeLessThan(4)
  }, 60_000)
})
