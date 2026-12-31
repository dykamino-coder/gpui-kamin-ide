import fs from 'node:fs'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import {
  line,
  prompt,
  reply,
  start,
  visible,
  prose,
  streamEntry,
  read,
  tmp,
  sessionAt,
} from './interrupted-preview.test-support'
import { interruptedTurn } from './restart-notice'
import { replayStreams, previewStream } from './stream-delivery'
import { repairJsonlTail } from './jsonl-repair'
import { publishSubmission } from './submission-receipts'
import { AntigravityTranscript } from './antigravity-transcript'
import { LiveAnswerFrames } from './claude-live-stream'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'

const frame = { ...reply('stub', null, 'reply to ONE'), __streaming: true }

it('separates an interrupted answer from a torn notice and keeps its proof for replay', () => {
  const { s, file } = start()
  const sidecar = file + '.bridge-notices.jsonl'
  fs.writeFileSync(sidecar, '{"type":"system"')
  streamEntry(s, frame, 'ONE')
  interruptedTurn(s, 'chat_closed', true)!()
  const lines = fs.readFileSync(sidecar, 'utf8').split('\n')
  expect(lines[0]).toBe('{"type":"system"')
  expect(JSON.parse(lines[1]!)).toHaveProperty('proof')
  expect(prose(visible(file))).toBe('wholereply to ONE')
})

it.each([0, 1])('the actual answer adapter opts in with protocol %i', (protocol) => {
  const { s, file } = start()
  s.streamProtocol = protocol
  const { handlers } = new LiveAnswerFrames(s.id, () => s, DEFAULT_STREAMING_SETTINGS)
  const bind = handlers.onMessagesRequest!()
  if (typeof bind !== 'function') throw new Error('Expected a pending question')
  const answer = bind({ role: 'user', content: 'ONE' })
  answer.onSnapshot!(frame as SynthAssistantEntry)
  answer.onEntryUpdate!(frame as SynthAssistantEntry, false)
  interruptedTurn(s, 'chat_closed', true)!()
  expect(prose(visible(file))).toBe('wholereply to ONE')
})

it.each(['late-id', 'big', 'broken', 'rewrite', 'renamed', 'after', 'after-id'])(
  'keeps only the base notice and replay: %s',
  async (mode) => {
    const { file, s } = start()
    const replace = () => fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('ONE', 'TWO'))
    if (mode === 'late-id') fs.appendFileSync(file, line(reply('old', 'q', 'reply')) + line(prompt('q2', 'old', 'TWO')))
    if (mode === 'broken') fs.writeFileSync(file, '{bad}\n' + fs.readFileSync(file, 'utf8'))
    const uuid = mode === 'late-id' ? 'q2' : 'q'
    const text = mode === 'late-id' ? 'TWO' : 'ONE'
    publishSubmission(s, { id: 'submission', text, state: 'read', uuid, createdAt: 1 })
    streamEntry(s, frame, text)
    if (mode === 'big') {
      const block = line({ type: 'progress', content: 'x'.repeat(1024 * 1024) })
      for (let i = 0; i < 17; i++) fs.appendFileSync(file, block)
      fs.appendFileSync(file, line({ type: 'system', uuid: 'last', parentUuid: 'q', content: 'Progress' }))
    }
    if (mode === 'rewrite') replace()
    if (mode === 'renamed') {
      fs.renameSync(file, file + '.previous')
      fs.copyFileSync(file + '.previous', file)
    }
    const sent: string[] = []
    s.ws = { readyState: 1, bufferedAmount: 0, send: (raw: string) => sent.push(raw) } as unknown as typeof s.ws
    replayStreams(s)
    const before = fs.readFileSync(file)
    interruptedTurn(s, 'app_closed', true)!()
    expect(fs.readFileSync(file).equals(before)).toBe(true)
    expect(sent).toHaveLength(2)
    expect(JSON.parse(sent[0]!).type).toBe('streaming:entry')
    const notice = JSON.parse(sent[1]!).entries[0]
    expect(notice).toMatchObject({ reason: 'app_closed', retry: { text }, parentUuid: mode === 'big' ? 'last' : uuid })
    expect(notice).not.toHaveProperty('proof')
    if (!mode.startsWith('after')) expect(notice.interruptedPreview).toBeUndefined()
    if (mode === 'after') replace()
    if (mode === 'after-id')
      fs.appendFileSync(file, line(prompt('r', 'q', 'TWO')) + line(reply('r2', 'r', 'NEW', 'end_turn')))
    if (mode === 'late-id' || mode === 'broken') await repairJsonlTail(file)
    expect(prose(visible(file))).not.toContain('reply to ONE')
    expect(visible(file).find((row) => row.subtype === 'turn_interrupted')?.retry?.text).toBe(text)
  },
)

it.each(['clear-rewind', 'migrate', 'no-step', 'late-db-next', 'previous', 'tool'])(
  'projected steps never supply saved words: %s',
  (mode) => {
    const dir = tmp(),
      input = join(dir, 'in.jsonl'),
      out = join(dir, 'out.jsonl'),
      s = sessionAt(dir, out)
    const user = (content: string, step_index?: number) =>
      line({ type: 'USER_INPUT', step_index, status: 'DONE', content })
    const step = (step_index: number, status: string, content: string, extra = {}) =>
      line({
        type: 'PLANNER_RESPONSE',
        source: 'MODEL',
        step_index,
        status,
        content,
        ...extra,
      })
    const open = () => new AntigravityTranscript(input, out, 'native', () => {})
    const tr = open()
    tr.streaming = (e) => previewStream(s, e)
    const earlier = mode === 'previous' || mode === 'tool'
    const tool = { tool_calls: [{ id: 't', name: 'sample', args: {} }] }
    const done = step(3, 'DONE', 'checking', mode === 'tool' ? tool : {})
    const result = line({ type: 'MCP_TOOL', step_index: 4, status: 'DONE', content: 'result' })
    fs.writeFileSync(
      input,
      user('ONE', 2) +
        (earlier ? done + (mode === 'tool' ? result : '') : '') +
        (mode === 'no-step' ? user('TWO') : '') +
        (mode === 'late-db-next' ? '' : step(earlier ? 5 : 3, 'GENERATING', 'uncommitted')),
    )
    tr.drain()
    if (mode === 'late-db-next') tr.preview({ step_index: 5, content: 'uncommitted', thinking: '' })
    const original = fs.readFileSync(out)
    const last = read(out).at(-1)!.uuid
    interruptedTurn(s, 'chat_closed', true)!()
    expect(fs.readFileSync(out)).toEqual(original)
    expect(visible(out).at(-1)).toMatchObject({ subtype: 'turn_interrupted', parentUuid: last })
    if (earlier) expect(prose(visible(out))).toContain('checking')
    if (mode === 'clear-rewind') {
      fs.appendFileSync(input, step(3, 'CLEARED', ''))
      tr.drain()
      fs.writeFileSync(input, user('ONE', 2))
    }
    if (mode === 'migrate') fs.writeFileSync(input, user('TWO', 2))
    if (mode === 'late-db-next') fs.appendFileSync(input, user('TWO', 4))
    for (let i = 0; i < 2; i++) {
      open().drain()
      expect(prose(visible(out))).not.toContain('uncommitted')
    }
  },
)
