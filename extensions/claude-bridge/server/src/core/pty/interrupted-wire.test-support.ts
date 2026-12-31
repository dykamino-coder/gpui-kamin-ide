import 'reflect-metadata'
import { Readable } from 'node:stream'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { vi } from 'vitest'
import { handleRequest } from '../proxy/mitm-request'
import type { LiveView } from '../proxy/mitm-live-view'
import { DEFAULT_STREAMING_SETTINGS } from '../proxy/streaming-settings'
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
