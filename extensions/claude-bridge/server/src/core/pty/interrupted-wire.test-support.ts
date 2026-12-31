import 'reflect-metadata'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import { handleRequest } from '../proxy/mitm-request'
import type { LiveView } from '../proxy/mitm-live-view'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
import { reply } from './interrupted-preview.test-support'
import { LiveAnswerFrames } from './claude-live-stream'
import type { PtySession } from '../types/pty'

const wire = vi.hoisted(() => ({ readers: [] as LiveView[] }))
vi.mock('../proxy/upstream-pool', () => ({ acquirePool: () => ({}) }))
vi.mock('undici', async (original) => ({
  ...(await original<object>()),
  fetch: async (_url: string, options: RequestInit) => {
    await new Response(options.body).text()
    return new Response('', { headers: { 'content-type': 'text/event-stream' } })
  },
}))
vi.mock('../proxy/mitm-sse-delivery', () => ({
  SseDelivery: class {
    constructor(_exchange: unknown, _body: unknown, reader: LiveView) {
      wire.readers.push(reader)
    }
  },
}))

export { wire }

export function upload(s: PtySession, body: string, mainModel?: string) {
  const { handlers } = new LiveAnswerFrames(s.id, () => s, DEFAULT_STREAMING_SETTINGS)
  const req = Object.assign(Readable.from([Buffer.from(body.slice(0, 20)), Buffer.from(body.slice(20))]), {
    headers: {},
    method: 'POST',
    url: '/v1/messages',
  })
  const res = Object.assign(new EventEmitter(), { setHeader() {} })
  return handleRequest(
    req as unknown as IncomingMessage,
    res as unknown as ServerResponse,
    { ptySessionId: s.id, mainModel, ...handlers },
    new Set(),
  )
}

export function placeholder(parent: string) {
  const row = reply('service-' + parent, parent, 'No response requested.', 'end_turn', 'service_' + parent)
  row.message.model = '<synthetic>'
  return row
}

export const text = (text: string) => ({ type: 'text', text })
export const note = text('<system-reminder>context</system-reminder>')

export function writeAnswer(reader: (typeof wire.readers)[number], n: number) {
  const send = (type: string, event: object) =>
    reader.write(Buffer.from('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...event }) + '\n\n'))
  send('message_start', {
    message: {
      id: 'msg_' + n,
      role: 'assistant',
      model: 'haiku',
      content: [],
      usage: { input_tokens: 2, cache_read_input_tokens: 60000 },
    },
  })
  send('content_block_start', { index: 0, content_block: text('') })
  for (const word of ['part ', String(n)])
    send('content_block_delta', { index: 0, delta: { type: 'text_delta', text: word } })
  return send
}
