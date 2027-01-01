// What the CLI asks the model for itself is no answer of the chat. The headers
// and the questions are those of Claude Code 2.1.354 (a stand-in of the API).
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Readable, Writable } from 'node:stream'
import { beforeEach, expect, it, vi } from 'vitest'

const upstream = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('undici', () => ({ fetch: upstream.fetch }))
vi.mock('../proxy/upstream-pool', () => ({ acquirePool: async () => ({ generation: 1 }), retirePoolOnReset: () => {} }))
import type { SynthAssistantEntry } from '../proxy/entry-synthesizer'
import { handleRequest } from '../proxy/mitm-request'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
import type { PtySession } from '../types/pty'
import { LiveAnswerFrames } from './claude-live-stream'
import { controls } from './cli-control-registry'

const RECAP = 'The user stepped away and is coming back. Recap in under 40 words.'
const frame = (type: string, more: object) => `event: ${type}\ndata: ${JSON.stringify({ type, ...more })}\n\n`
const stream = (model: string, text: string) =>
  frame('message_start', {
    message: { id: 'msg_1', type: 'message', role: 'assistant', model, content: [], usage: { input_tokens: 9000 } },
  }) +
  frame('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) +
  frame('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) +
  frame('content_block_stop', { index: 0 }) +
  frame('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 9 } }) +
  frame('message_stop', {})

let counted: SynthAssistantEntry[] = []
beforeEach(() => void (counted = []))

/** The text the chat was shown while the CLI got this answer. */
async function shown(
  kind: string | undefined,
  question: unknown,
  { model = 'claude-opus-5-6', side = undefined as unknown, headers = {} } = {},
) {
  let text = ''
  const ws = {
    readyState: 1,
    bufferedAmount: 0,
    send: (raw: string) => {
      const { type, entry, appendText } = JSON.parse(raw)
      if (type === 'streaming:delta') text += appendText
      else if (type === 'streaming:entry') text = entry.message.content[0]?.text ?? text
    },
  }
  const session = { id: 's', ws, streamProtocol: 1 } as unknown as PtySession
  if (side) controls.set(session, { dialog: { side } } as never)
  upstream.fetch.mockImplementation(async (_url: string, request: { body: ReadableStream }) => {
    await new Response(request.body).text() // the answer comes to a whole question
    return new Response(stream(model, 'Words of the model'), { headers: { 'content-type': 'text/event-stream' } })
  })
  const body = JSON.stringify({ model, messages: [{ role: 'user', content: question }], stream: true })
  const req = Object.assign(Readable.from([Buffer.from(body)]), {
    headers: { host: 'api.anthropic.com', ...(kind ? { 'x-claude-code-request-class': kind } : {}), ...headers },
    method: 'POST',
    url: '/v1/messages?beta=true',
    socket: new EventEmitter(),
  })
  const got: Buffer[] = []
  const res = Object.assign(new Writable({ write: (chunk, _, done) => (got.push(chunk), done()) }), {
    statusCode: 0,
    headersSent: false,
    setHeader: () => {},
  })
  const { handlers } = new LiveAnswerFrames('s', () => session, DEFAULT_STREAMING_SETTINGS)
  const options = {
    ptySessionId: 's',
    mainModel: 'claude-opus-5-6',
    onUsage: (it: SynthAssistantEntry) => counted.push(it),
    ...handlers,
  }
  await handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, options as never, new Set())
  await vi.waitFor(() => expect(res.writableFinished).toBe(true))
  await vi.waitFor(() => expect(counted).toHaveLength(1))
  expect(Buffer.concat(got).toString()).toContain('Words of the model')
  return text
}

it('the recap of a chat left alone is no answer, and is counted', async () => {
  expect(await shown('auxiliary', RECAP)).toBe('')
  expect(counted[0]!.usage).toBeTruthy()
})

it('an answer of the chat streams, whoever has woken the agent and whatever its model', async () => {
  expect(await shown('main', 'hello there')).toBe('Words of the model')
  counted = []
  expect(await shown('main', '<task-notification>\n<status>completed</status>\n</task-notification>')).toBe(
    'Words of the model',
  )
  counted = []
  expect(await shown('main', 'hello there', { model: 'claude-haiku-5-5' })).toBe('Words of the model')
})

it('the same words in a question of the person do not hide its answer', async () => {
  expect(await shown('main', RECAP)).toBe('Words of the model')
})

it('the answer to a /btw goes to its question; one asked in the console stays there', async () => {
  const question = [
    { type: 'text', text: '<system-reminder>This is a side question from the user.</system-reminder>\n\n' },
    { type: 'text', text: 'what is this' },
  ]
  const answer = vi.fn()
  const side = { answer: (texts: string[]) => (texts.at(-1) === 'what is this' ? answer : undefined) }
  expect(await shown('auxiliary', question, { side })).toBe('')
  counted = []
  // While a tool of the turn runs, the message begins with a stand-in for its result.
  answer.mockClear()
  const running = { type: 'tool_result', tool_use_id: 'toolu_1', content: 'Still running' }
  expect(await shown('auxiliary', [running, ...question], { side })).toBe('')
  expect(answer).toHaveBeenCalled()
  expect(answer.mock.lastCall![0].message.content).toEqual([{ type: 'text', text: 'Words of the model' }])
  counted = []
  expect(await shown('auxiliary', question)).toBe('')
})
it('a compaction tells only that it goes on', async () => {
  expect(await shown('compaction', 'Write a summary')).toBe('')
})

it('an answer of an agent stays with the agent', async () => {
  expect(await shown('main', 'look', { headers: { 'x-claude-code-agent-id': 'look-1@team' } })).toBe('')
  expect(counted[0]).toMatchObject({ isSidechain: true, subagentId: 'look-1@team' })
})

it('a CLI that does not name its requests is judged by the model, as before', async () => {
  expect(await shown(undefined, 'hello there')).toBe('Words of the model')
  counted = []
  expect(await shown(undefined, 'Write a title', { model: 'claude-haiku-5-5' })).toBe('')
})
