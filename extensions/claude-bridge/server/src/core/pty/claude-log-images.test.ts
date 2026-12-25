// A chat that ran on ChatGPT and lost conversation.json opens as a Claude chat
// on its shared log. Claude's API refuses a `data:` URL as an image address, so
// one old picture anywhere in the log failed every request of the chat.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import { CodexTranscriptProjector } from '../codex/transcript'
import { transcriptPathOf } from '../conversation/native-paths'
import { convertDataUrlImages } from './claude-log-images'
import { repairTranscriptForResume } from './session-resume-helpers'

const ID = '11111111-2222-4333-8444-666666666666'
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64')
const inline = `data:image/png;base64,${PNG}`
const base64 = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG } }
let root: string
let file: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(process.env.BRIDGE_TEST_TMP || os.tmpdir(), 'claude-images-'))
  file = transcriptPathOf(path.join(root, 'chat'), ID)
  fs.mkdirSync(path.dirname(file), { recursive: true })
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(path.dirname(file), { recursive: true, force: true })
})

const line = (row: unknown) => JSON.stringify(row) + '\n'
const user = (uuid: string, content: unknown, extra = {}) =>
  line({ type: 'user', uuid, parentUuid: null, ...extra, message: { role: 'user', content } })
const old = (uuid: string) =>
  user(
    uuid,
    [
      { type: 'text', text: 'look' },
      { type: 'image', source: { type: 'url', url: inline } },
    ],
    { engine: 'codex' },
  )
const oldResult = (uuid: string) =>
  user(
    uuid,
    [{ type: 'tool_result', tool_use_id: 'c', content: [{ type: 'image', source: { type: 'url', url: inline } }] }],
    {
      engine: 'codex',
    },
  )
const rows = () =>
  fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((text) => JSON.parse(text))
/** Every image address in the log that holds the picture itself. */
const refused = (value: unknown): number =>
  !value || typeof value !== 'object'
    ? 0
    : Object.values(value).reduce(
        (sum, item) => sum + refused(item),
        (value as { type?: string; url?: string }).type === 'url' && /^data:/.test((value as { url: string }).url)
          ? 1
          : 0,
      )

it('leaves no data: picture in a ChatGPT log that Claude is about to resume, however old', async () => {
  // The resume repair reads at most the last 16 MB; the first picture is older.
  const filler = Array.from({ length: 18 }, (_, i) => user(`f${i}`, 'x'.repeat(1024 * 1024))).join('')
  fs.writeFileSync(file, user('u0', 'hi') + old('u1') + filler + oldResult('u2') + user('u3', 'and now?'))
  await repairTranscriptForResume(path.join(root, 'chat'), ID)
  const after = rows()
  expect(refused(after)).toBe(0)
  expect(after.map((row) => row.uuid)).toEqual([
    'u0',
    'u1',
    ...Array.from({ length: 18 }, (_, i) => `f${i}`),
    'u2',
    'u3',
  ])
  expect(after[1]).toMatchObject({ engine: 'codex', message: { content: [{ type: 'text', text: 'look' }, base64] } })
  expect(after.at(-2).message.content[0].content).toEqual([base64])
})

it('writes new ChatGPT pictures so that nothing is left to convert', async () => {
  const event = { threadId: 't', at: 0, turnId: 'u' }
  const projector = new CodexTranscriptProjector()
  const events: AgentEvent[] = [
    { ...event, kind: 'message.user', id: 'm', text: 'look', media: [{ type: 'image', url: inline }] },
    ...(['mcp', 'dynamic'] as const).map((source): AgentEvent => ({
      ...event,
      kind: 'tool.completed',
      id: `call-${source}`,
      tool: { source, server: 'bridge', name: 'Shot' },
      input: {},
      status: 'completed',
      output: [{ type: 'image', url: inline }],
    })),
  ]
  fs.writeFileSync(
    file,
    user('u0', 'hi') +
      events
        .flatMap((e) => projector.project(e))
        .map(line)
        .join(''),
  )
  expect(refused(rows())).toBe(0)
  expect(await convertDataUrlImages(file)).toBe(false)
})

it('changes only the rows with such a picture, byte for byte, and only once', async () => {
  const quoted = user('u1', `a row that quotes {"type":"url","url":"${inline}"}`)
  const spaced = '{ "type": "user",  "uuid": "u2" }\r\n\n'
  const remote = user('u3', [{ type: 'image', source: { type: 'url', url: 'https://example.invalid/a.png' } }])
  const torn = '{"type":"user","message":{"content":[{"type":"image","source":{"type":"url","url":"data:image/pn'
  fs.writeFileSync(file, quoted + spaced + old('u4') + remote + 'не JSON\n' + torn)
  expect(await convertDataUrlImages(file)).toBe(true)
  const converted = user('u4', [{ type: 'text', text: 'look' }, base64], { engine: 'codex' })
  expect(fs.readFileSync(file, 'utf8')).toBe(quoted + spaced + converted + remote + 'не JSON\n' + torn)
  const { ino, mtimeMs } = fs.statSync(file)
  expect(await convertDataUrlImages(file)).toBe(false)
  expect(fs.statSync(file)).toMatchObject({ ino, mtimeMs })
  expect(fs.readdirSync(path.dirname(file))).toEqual([`${ID}.jsonl`])
})

it('finds a marker that straddles two reads', async () => {
  for (const shift of [1, 6, 12]) {
    const head = old('u1').indexOf('"url":"data:')
    const pad = user('p', '')
    fs.writeFileSync(file, user('p', 'x'.repeat(4 * 1024 * 1024 - pad.length - head - shift)) + old('u1'))
    expect(await convertDataUrlImages(file)).toBe(true)
    expect(refused(rows())).toBe(0)
  }
})
