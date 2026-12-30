// The HTTP shapes this library reads and writes, and the pure helpers of one
// request: the runtime's fetch, a session URL's HTTP origin, a deadline joined
// with the caller's signals, a body bounded by its deadline or a size, and the
// token on the sync routes. No route table: ./http-client.ts sends requests,
// ./http.ts adds the Bridge server's named routes.
export type Signal = AbortController['signal']

export interface HttpBody {
  getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> }
}
/** The part of a fetch Response this library reads. */
export interface HttpResponse {
  ok: boolean
  status: number
  headers: { get(name: string): string | null }
  body: HttpBody | null
  text(): Promise<string>
}
/** A multipart body (a page's FormData); the runtime sets its content type. */
export interface HttpForm {
  append(name: string, value: unknown, fileName?: string): void
}
export interface HttpRequest {
  method?: string
  headers?: Record<string, string>
  body?: string
  signal?: Signal
  redirect?: 'error' | 'manual'
  /** A page's cookie session (the browser workspace host). */
  credentials?: 'same-origin'
  cache?: 'no-store'
}
/** A streaming transport can renew the deadline as it drains the request body. */
export type HttpFetch = (url: string, init: HttpRequest, progress?: () => void) => Promise<HttpResponse>
/** A request this client sends: a multipart form reaches only a fetch that takes one (the runtime's). */
export type HttpInit = Omit<HttpRequest, 'body'> & { body?: string | HttpForm }

// Renew the deadline when the transport asks for another block. The request
// size is the byte length of the same JSON used to check the snapshot digest.
async function* uploadBlocks(bytes: Uint8Array, progress?: () => void) {
  const size = 64 * 1024
  for (let offset = 0; offset < bytes.length; offset += size) {
    progress?.()
    yield bytes.subarray(offset, offset + size)
  }
  progress?.()
}

type StreamingRequest = Omit<HttpRequest, 'body'> & { body: AsyncIterable<Uint8Array>; duplex: 'half' }
type RuntimeFetch = (url: string, init: HttpRequest | StreamingRequest) => Promise<HttpResponse>

/** The runtime's fetch (every Node 18+, browser, Deno and Bun has one). */
export function runtimeFetch(encodeUpload?: (text: string) => Uint8Array): HttpFetch {
  return (url, init, progress) => {
    const fetch = (globalThis as { fetch?: RuntimeFetch }).fetch
    if (!fetch) return Promise.reject(new Error('This runtime has no fetch; pass one'))
    if (!encodeUpload || typeof init.body !== 'string') return fetch(url, init)
    const bytes = encodeUpload(init.body)
    return fetch(url, {
      ...init, duplex: 'half', body: uploadBlocks(bytes, progress),
      headers: { ...init.headers, 'Content-Length': String(bytes.length) },
    })
  }
}

/** The HTTP origin of a socket URL: http(s) for ws(s), without its /ws path,
 *  localhost as 127.0.0.1 (the address the session socket uses). */
export function bridgeHttpBase(serverUrl: string): string {
  return serverUrl
    .trim()
    .replace(/^ws/i, 'http')
    .replace(/\/+$/, '')
    .replace(/\/ws(?:\/[a-z]+)?$/, '')
    .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1')
}

/** A deadline of `ms` joined with every given signal (the request's own and
 *  the caller's); it bounds the body read too. `timedOut` tells a late answer
 *  from a cancel; `clear` ends it: the timer and every listener go. It ends by
 *  itself when it fires. The timer never keeps a process alive. */
export function deadline(ms: number, ...signals: Array<Signal | undefined>): {
  signal: Signal; timedOut(): boolean; clear(): void; progress(): void
} {
  const controller = new AbortController()
  const sources = signals.filter((signal): signal is Signal => signal !== undefined)
  let expired = false
  let closed = false
  let timer: ReturnType<typeof setTimeout>
  const clear = () => {
    closed = true
    clearTimeout(timer)
    for (const signal of sources) signal.removeEventListener('abort', abort)
  }
  const abort = () => {
    clear()
    controller.abort()
  }
  const progress = () => {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => {
      expired = true
      abort()
    }, ms)
    ;(timer as { unref?: () => void }).unref?.()
  }
  progress()
  if (sources.some((signal) => signal.aborted)) abort()
  else for (const signal of sources) signal.addEventListener('abort', abort, { once: true })
  return { signal: controller.signal, timedOut: () => expired, clear, progress }
}

/** `response` whose deadline ends with its body: at its end, an error, a
 *  cancel, or once text() is read. Until then the deadline bounds the read. */
export function boundedBy(response: HttpResponse, limit: { clear(): void }): HttpResponse {
  const body = response.body
  if (!body) {
    limit.clear()
    return response
  }
  return {
    ok: response.ok,
    status: response.status,
    headers: response.headers,
    body: {
      getReader: () => {
        const reader = body.getReader()
        return {
          read: async () => {
            try {
              const next = await reader.read()
              if (next.done) limit.clear()
              return next
            } catch (error) {
              limit.clear()
              throw error
            }
          },
          cancel: async () => {
            limit.clear()
            await reader.cancel()
          },
        }
      },
    },
    text: async () => {
      try {
        return await response.text()
      } finally {
        limit.clear()
      }
    },
  }
}

export const TOO_LARGE = 'Bridge response exceeds the browser limit'

/** The body as text, refused past `maxBytes` decoded bytes (compressed and chunked bodies too). */
export async function responseText(response: HttpResponse, maxBytes?: number): Promise<string> {
  if (!maxBytes || !response.body) return response.text()
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let size = 0
  try {
    for (;;) {
      const next = await reader.read()
      if (next.done || !next.value) return text + decoder.decode()
      size += next.value.byteLength
      if (size > maxBytes) throw new Error(TOO_LARGE)
      text += decoder.decode(next.value, { stream: true })
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

/** Sync routes always authenticate with the token the client host owns. */
export function withSyncAuthorization(path: string, init: HttpRequest | undefined, token: string | undefined): HttpRequest | undefined
export function withSyncAuthorization(path: string, init: HttpInit | undefined, token: string | undefined): HttpInit | undefined
export function withSyncAuthorization(path: string, init: HttpInit | undefined, token: string | undefined): HttpInit | undefined {
  if (!path.startsWith('/api/sync/') || !token) return init
  return { ...init, headers: { ...(init?.headers ?? {}), Authorization: `Bearer ${token}` } }
}
