// The server's HTTP API from @kamin/bridge-client/http, with a scripted fetch:
// no Node file system and no IDE. The rules a third-party program needs as much
// as KaminIDE: a pinned origin, the token on sync routes only, a deadline that
// bounds the body too, two different 404s, and an export that never calls an
// incomplete transcript done.
import { afterEach, expect, it, vi } from 'vitest'
import { WIRE, WIRE_HEADER, agreeWire } from '../transport/wire-versions.js'
import { BridgeHttp, deleteConversationOnServer, exportTranscripts, HttpError, type HttpFetch, type HttpRequest, type HttpResponse } from '../http.js'

afterEach(() => vi.useRealTimers())

function response(body: string | Uint8Array[], init: { status?: number; headers?: Record<string, string> } = {}): HttpResponse {
  const chunks = typeof body === 'string' ? [new TextEncoder().encode(body)] : [...body]
  return {
    ok: (init.status ?? 200) < 300,
    status: init.status ?? 200,
    headers: { get: (name) => init.headers?.[name.toLowerCase()] ?? null },
    body: { getReader: () => ({ read: async () => (chunks.length ? { done: false, value: chunks.shift()! } : { done: true }), cancel: async () => {} }) },
    text: async () => (typeof body === 'string' ? body : ''),
  }
}

it('keeps every route on the pinned origin and the token on sync routes only', async () => {
  const calls: Array<[string, HttpRequest]> = []
  const fetch: HttpFetch = async (url, init) => {
    calls.push([url, init])
    return response('{"ok":true}')
  }
  const http = new BridgeHttp('https://bridge.example', 'secret-token', { pinned: true, fetch })
  expect(() => http.target('//elsewhere.example/x')).toThrow('Expected a relative Bridge API path')
  expect(() => http.target('https://elsewhere.example/x')).toThrow('Expected a relative Bridge API path')
  await http.request('/api/sync/state')
  await http.request('/api/dashboard/tokens')
  expect(calls.map(([url, init]) => [url, init.headers?.Authorization, init.redirect])).toEqual([
    ['https://bridge.example/api/sync/state', 'Bearer secret-token', 'error'],
    ['https://bridge.example/api/dashboard/tokens', undefined, 'error'],
  ])
  expect(await http.serverFetch('/api/sync/state', undefined)).toMatchObject({ ok: true, data: { ok: true } })
})

it('refuses a body past its limit and bounds the body read by the deadline', async () => {
  vi.useFakeTimers()
  const big = new BridgeHttp('http://127.0.0.1:1', undefined, { maxBytes: 4, fetch: async () => response('12345') })
  await expect(big.request('/health')).rejects.toThrow('exceeds the browser limit')
  let aborted = false
  const slow = new BridgeHttp('http://127.0.0.1:1', undefined, {
    fetch: async (_url, init) => {
      init.signal?.addEventListener('abort', () => (aborted = true))
      return response('')
    },
  })
  await slow.fetchResponse('/health', undefined, 1000)
  await vi.advanceTimersByTimeAsync(1000)
  expect(aborted).toBe(true)
})

it('keeps the request\'s own signal and redirect, joined with the caller\'s signal and the deadline', async () => {
  const seen: HttpRequest[] = []
  const fetch: HttpFetch = async (_url, init) => {
    seen.push(init)
    return response('{}')
  }
  const cancelled = new AbortController()
  cancelled.abort()
  const open = new BridgeHttp('http://127.0.0.1:1', undefined, { fetch })
  await open.fetchResponse('/x', { signal: cancelled.signal, redirect: 'error' })
  expect(seen[0]!.signal?.aborted).toBe(true)
  expect(seen[0]!.redirect).toBe('error')
  const caller = new AbortController()
  await open.fetchResponse('/x', {}, 8000, caller.signal)
  caller.abort()
  expect(seen[1]!.signal?.aborted).toBe(true)
  expect(seen[1]!.redirect).toBeUndefined()
  // Pinned: no redirect whatever the request says.
  await new BridgeHttp('http://127.0.0.1:1', undefined, { fetch, pinned: true }).fetchResponse('/x', {})
  expect(seen[2]!.redirect).toBe('error')
})

it('releases the deadline once the body is read, failed or cancelled', async () => {
  vi.useFakeTimers()
  const listening = (controller: AbortController) => {
    let count = 0
    const add = controller.signal.addEventListener.bind(controller.signal)
    const remove = controller.signal.removeEventListener.bind(controller.signal)
    controller.signal.addEventListener = ((...args: Parameters<typeof add>) => (count++, add(...args))) as typeof add
    controller.signal.removeEventListener = ((...args: Parameters<typeof remove>) => (count--, remove(...args))) as typeof remove
    return () => count
  }
  const http = new BridgeHttp('http://127.0.0.1:1', undefined, { fetch: async () => response('{"a":1}') })
  for (const read of [
    (r: HttpResponse) => r.text(),
    async (r: HttpResponse) => {
      const reader = r.body!.getReader()
      while (!(await reader.read()).done);
    },
    (r: HttpResponse) => r.body!.getReader().cancel(),
  ]) {
    const caller = new AbortController()
    const count = listening(caller)
    const own = new AbortController()
    const ownCount = listening(own)
    await read(await http.fetchResponse('/x', { signal: own.signal }, 8000, caller.signal))
    expect([count(), ownCount(), vi.getTimerCount()]).toEqual([0, 0, 0])
  }
  const caller = new AbortController()
  const count = listening(caller)
  expect(await http.request('/x', undefined, caller.signal)).toMatchObject({ ok: true, data: { a: 1 } })
  expect([count(), vi.getTimerCount()]).toEqual([0, 0])
})

it('resolves a token to its owner, reads a refusal as null and throws when the server fails', async () => {
  const sent: HttpRequest[] = []
  const http = (status: number, body: string) =>
    new BridgeHttp('https://bridge.example', undefined, { fetch: async (_url, init) => (sent.push(init), response(body, { status })) })
  expect(await http(200, '{"id":"owner-1"}').resolveToken('secret')).toEqual({ id: 'owner-1' })
  expect(sent[0]).toMatchObject({ method: 'POST', body: '{"token":"secret"}', redirect: 'manual' })
  expect(await http(401, '{"error":"revoked"}').resolveToken('secret')).toBeNull()
  expect(await http(302, '').resolveToken('secret')).toBeNull()
  expect(await http(200, '{"id":""}').resolveToken('secret')).toBeNull()
  await expect(http(503, 'down').resolveToken('secret')).rejects.toMatchObject({ name: 'HttpError', reason: 'status', status: 503 })
  // A create answer without the name keeps the one asked for.
  expect(await http(201, '{"token":"t"}').createToken('workspace-1')).toEqual({ name: 'workspace-1', token: 't' })
})

it('answers createToken and serverVersion with typed results and tells why a request failed', async () => {
  const answer = (route: string): HttpResponse => {
    if (route.endsWith('/tokens')) return response(JSON.stringify({ id: 't1', name: 'me', token: 'secret', createdAt: '2026-12-17T00:00:00Z' }), { status: 201 })
    if (route.endsWith('/bridge-version')) return response('Not Found', { status: 404 })
    return response(JSON.stringify({ status: 'ok', version: '6.3.258' }))
  }
  const http = new BridgeHttp('https://bridge.example', undefined, { fetch: async (url) => answer(url) })
  expect(await http.createToken('me')).toEqual({ id: 't1', name: 'me', token: 'secret', createdAt: '2026-12-17T00:00:00Z' })
  expect(await http.serverVersion()).toEqual({ version: '6.3.258' }) // the legacy /health answer
  const failure = async (fetch: HttpFetch, signal?: AbortSignal) =>
    new BridgeHttp('https://bridge.example', undefined, { fetch }).createToken('me', signal).then(() => null, (error: unknown) => error)
  expect(await failure(async () => response('{"error":"name is required"}', { status: 400 }))).toMatchObject({
    name: 'HttpError', reason: 'status', status: 400, message: 'name is required', body: { error: 'name is required' },
  })
  expect(await failure(async () => response('{"id":1}'))).toMatchObject({ reason: 'invalid-answer', status: 200 })
  expect(await failure(async () => { throw new TypeError('fetch failed') })).toMatchObject({ reason: 'transport', message: 'fetch failed' })
  const cancelled = new AbortController()
  cancelled.abort()
  const aborting: HttpFetch = async (_url, init) => {
    if (init.signal?.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
    return response('{}')
  }
  expect(await failure(aborting, cancelled.signal)).toMatchObject({ reason: 'aborted' })
  expect(await failure(async () => response('{}', { status: 500 }))).toBeInstanceOf(HttpError)
})

it('deletes through a chat only on a server without the route, not on one that lost the conversation', async () => {
  const connection = { deleteConversationData: vi.fn(async () => ({ ok: true })) }
  const server = { serverUrl: 'wss://bridge.example/ws/session', token: 'synthetic' }
  const gone: HttpFetch = async () => response('{"ok":false,"code":"not-found"}', { status: 404 })
  expect(await deleteConversationOnServer(server, 'c1', () => connection, gone)).toEqual({ ok: true })
  expect(connection.deleteConversationData).not.toHaveBeenCalled()
  const old: HttpFetch = async () => response('Not Found', { status: 404 })
  expect(await deleteConversationOnServer(server, 'c1', () => connection, old)).toEqual({ ok: true })
  expect(connection.deleteConversationData).toHaveBeenCalledWith('c1')
  expect(await deleteConversationOnServer(server, 'c1', () => null, old)).toMatchObject({ ok: false, error: expect.stringContaining('open chat') })
})

it('isolates a transcript whose range or sink fails, and counts only transcripts read to their end', async () => {
  const bytes = (text: string) => new TextEncoder().encode(text)
  let cancelled = 0
  const listed = (ids: string[]) => response(JSON.stringify({ transcripts: ids.map((conversationId) => ({ conversationId, size: 2 })) }))
  const body = (url: string): HttpResponse => {
    const chunks = url.includes('/short?') ? [bytes('a')] : [bytes('o'), bytes('k')]
    const base = response(chunks, { headers: { 'x-total-size': '2' } })
    return { ...base, body: { getReader: () => ({ ...base.body!.getReader(), cancel: async () => void (cancelled += 1) }) } }
  }
  const server = (ids: string[]): HttpFetch => async (url) => (url.endsWith('/transcripts') ? listed(ids) : body(url))
  const http = (ids: string[]) => new BridgeHttp('https://bridge.example', 'tok', { fetch: server(ids) })
  // A plain sink that lets the range error through: the next transcript is still exported.
  const saved: string[] = []
  const plain = async (state: { conversationId: string }, ranges: AsyncIterable<Uint8Array>) => {
    for await (const _chunk of ranges) void _chunk
    saved.push(state.conversationId)
    return {}
  }
  const broken = await exportTranscripts(http(['short', 'whole']), 'tok', plain, () => {})
  expect(saved).toEqual(['whole'])
  expect(broken).toMatchObject({ success: false, count: 1, error: expect.stringContaining('short: Incomplete transcript range') })
  // A sink that reads nothing, or stops early, has not exported the transcript.
  const lazy = await exportTranscripts(http(['whole']), 'tok', async () => ({}), () => {})
  expect(lazy).toMatchObject({ success: false, count: 0, error: expect.stringContaining('whole: ') })
  cancelled = 0
  const early = await exportTranscripts(http(['whole']), 'tok', async (_state, ranges) => {
    for await (const _chunk of ranges) break
    return {}
  }, () => {})
  expect(early).toMatchObject({ success: false, count: 0 })
  expect(cancelled).toBe(1) // the open range is released
  // A sink that throws fails its transcript only.
  const throwing = await exportTranscripts(http(['whole', 'whole2']), 'tok', async (state, ranges) => {
    if (state.conversationId === 'whole') throw new Error('disk full')
    for await (const _chunk of ranges) void _chunk
    return {}
  }, () => {})
  expect(throwing).toEqual({ success: false, count: 1, error: '1/2 failed: whole: disk full' })
})

it('exports into any sink and never reports an incomplete transcript as done', async () => {
  const bytes = (text: string) => new TextEncoder().encode(text)
  const fetch: HttpFetch = async (url) => {
    if (url.endsWith('/api/dashboard/transcripts')) return response(JSON.stringify({ transcripts: [{ conversationId: 'whole', size: 5 }, { conversationId: 'cut', size: 5 }] }))
    return url.includes('/whole?') ? response([bytes('hel'), bytes('lo')], { headers: { 'x-total-size': '5' } }) : response([bytes('he')], { headers: { 'x-total-size': '5' } })
  }
  const saved = new Map<string, string>()
  const result = await exportTranscripts(new BridgeHttp('https://bridge.example', 'tok', { fetch }), 'tok', async (state, ranges) => {
    let text = ''
    try {
      for await (const chunk of ranges) text += new TextDecoder().decode(chunk)
    } catch (error) {
      return { error: (error as Error).message }
    }
    saved.set(state.conversationId, text)
    return {}
  }, () => {})
  expect(saved).toEqual(new Map([['whole', 'hello']]))
  expect(result).toEqual({ success: false, count: 1, error: '1/2 failed: cut: Incomplete transcript range at offset 0' })
})

it('names its HTTP wire on every request and refuses an answer it cannot read, typed', async () => {
  const sent: HttpRequest[] = []
  const http = (answer: () => HttpResponse) => new BridgeHttp('https://bridge.example', undefined, { fetch: async (_url, init) => (sent.push(init), answer()) })
  // A 1.0.182 server answers without the header: wire 1.
  expect(await http(() => response('{"version":"6.3.1"}')).serverVersion()).toEqual({ version: '6.3.1' })
  expect(sent[0]!.headers).toMatchObject({ [WIRE_HEADER]: String(WIRE.http) })
  const newer = response('{}', { headers: { [WIRE_HEADER.toLowerCase()]: String(WIRE.http + 1) } })
  await expect(http(() => newer).call('server.version')).rejects.toMatchObject({ name: 'HttpError', reason: 'wire', body: { kind: 'wire-refused', channel: 'http' } })
  const refusal = (agreeWire('http', 0) as { refusal: unknown }).refusal
  const refused = response(JSON.stringify({ error: 'x', wireRefused: refusal }), { status: 400, headers: { [WIRE_HEADER.toLowerCase()]: String(WIRE.http) } })
  const error = await http(() => refused).call('server.version').catch((e: unknown) => e)
  expect(error).toMatchObject({ reason: 'wire', status: 400 })
  expect((error as Error).message).toMatch(/http wire .* Update the older side/)
})