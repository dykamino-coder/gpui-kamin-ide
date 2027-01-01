import { convertHtml } from './web-html'
import { PageDecoder } from './web-encoding'
import type { ToolCallContext } from '../tool-context'
import { blockReason, isLikelyIntranetHost } from './web-address'
import { errorResult, textResult } from '../tool-result'
import { errorText } from '@kamin/bridge-contracts/error-text'
export type McpResult = ReturnType<typeof textResult>

const MAX_REDIRECTS = 5
const MAX_CONTENT_BYTES = 500 * 1024 // 500 KB — well under the CLI's ~720KB MCP-response budget
const MAX_RAW_HTML_BYTES = 5 * 1024 * 1024 // 5 MB — cap input before regex to prevent ReDoS

// Node fetch wraps transport errors in TypeError('fetch failed'). Expose only
// known diagnostic codes, never arbitrary peer messages or nested request data.
function transportFailure(error: unknown): string | null {
  const codes: Record<string, string> = {
    ENOTFOUND: 'DNS lookup failed', EAI_AGAIN: 'DNS lookup failed',
    ECONNREFUSED: 'connection refused', ECONNRESET: 'connection reset', ENETUNREACH: 'network unreachable',
    ETIMEDOUT: 'request timed out', UND_ERR_CONNECT_TIMEOUT: 'connection timed out',
    UND_ERR_HEADERS_TIMEOUT: 'response headers timed out', UND_ERR_BODY_TIMEOUT: 'response body timed out',
    CERT_HAS_EXPIRED: 'TLS certificate expired', ERR_TLS_CERT_ALTNAME_INVALID: 'TLS certificate hostname mismatch',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'TLS certificate validation failed', SELF_SIGNED_CERT_IN_CHAIN: 'TLS certificate validation failed',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'TLS certificate validation failed', UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'TLS certificate validation failed',
  }
  if (!(error instanceof Error)) return null
  for (const entry of [error, error.cause]) {
    if (!entry || typeof entry !== 'object' || !('code' in entry)) continue
    const code = entry.code
    if (typeof code === 'string' && Object.hasOwn(codes, code)) return codes[code] + ' (' + code + ')'
  }
  return null
}

/** Read a response body, aborting once `maxBytes` is buffered. Enforces the cap
 *  even for chunked / no-Content-Length responses (where a post-hoc slice would
 *  already have materialised the whole body — the OOM the declared-length bail
 *  can't catch). */
export async function readCapped(resp: Response, maxBytes: number, signal?: AbortSignal): Promise<{ text: string; truncated: boolean }> {
  const reader = resp.body?.getReader()
  if (!reader) {
    signal?.throwIfAborted()
    return { text: '', truncated: false }
  }
  // cancel() closes pending reads immediately but may return a promise that
  // never settles while the transport tears down. Do not await that promise.
  const cancel = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', cancel, { once: true })
  if (signal?.aborted) cancel()
  const decoder = new PageDecoder(resp.headers.get('content-type')?.toLowerCase())
  let text = ''
  let remaining = maxBytes
  try {
    for (;;) {
      const { done, value } = await reader.read()
      signal?.throwIfAborted()
      if (done) return { text: text + decoder.end(), truncated: false }
      const part = value.subarray(0, remaining)
      text += decoder.write(part)
      remaining -= part.byteLength
      if (!remaining) {
        // Don't flush a partial character or wait for another network chunk.
        cancel()
        return { text: text + decoder.end(true), truncated: true }
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

/** Fetch following up to MAX_REDIRECTS hops, re-validating each hop's target
 *  against blockReason so a public URL can't 302 into an internal address. */
async function fetchGuarded(start: URL, headers: Record<string, string>, signal: AbortSignal): Promise<Response | McpResult> {
  let current = start
  for (let hop = 0; ; hop++) {
    signal.throwIfAborted()
    const reason = await blockReason(current, signal)
    signal.throwIfAborted()
    if (reason) return errorResult(`URL targets a blocked address (${reason})`)
    const resp = await fetch(current.toString(), { headers, signal, redirect: 'manual' })
    if (signal.aborted) {
      void resp.body?.cancel().catch(() => {})
      signal.throwIfAborted()
    }
    const isRedirect = resp.status >= 300 && resp.status < 400 && resp.headers.get('location')
    if (!isRedirect) return resp
    void resp.body?.cancel().catch(() => {})
    if (hop >= MAX_REDIRECTS) return errorResult(`Too many redirects fetching ${start.toString()}`)
    try { current = new URL(resp.headers.get('location')!, current) } catch { return errorResult('Invalid redirect location') }
  }
}

export async function webFetch(input: Record<string, unknown>, context?: ToolCallContext): Promise<McpResult> {
  const url = input.url
  if (typeof url !== 'string' || !url) return errorResult('url is required')

  const prompt = (input.prompt as string) || 'Extract the main content from this page'
  const allowHttp = input.allow_http === true

  try {
    // Validate URL
    let parsedUrl: URL
    try {
      parsedUrl = new URL(url)
    } catch {
      return errorResult(`Invalid URL: ${url}`)
    }

    // Auto-upgrade http → https, EXCEPT when the caller opts out (allow_http)
    // or the host looks like an intranet name that has no public TLS (an https
    // handshake there would just fail). SSRF is enforced per-hop by fetchGuarded.
    if (parsedUrl.protocol === 'http:' && !allowHttp && !isLikelyIntranetHost(parsedUrl.hostname.toLowerCase())) {
      parsedUrl.protocol = 'https:'
    }

    // Fetch with per-hop SSRF revalidation (a public URL must not 302 into an
    // internal address) — returns an McpResult on block/redirect-limit.
    const timeout = AbortSignal.timeout(30_000)
    const signal = context?.signal ? AbortSignal.any([context.signal, timeout]) : timeout
    const fetched = await fetchGuarded(parsedUrl, {
      'User-Agent': 'Mozilla/5.0 (compatible; OpenClaudeBridge/1.0)',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    }, signal)
    if (!(fetched instanceof Response)) return fetched
    const response = fetched

    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      return errorResult(`HTTP ${response.status} ${response.statusText} for ${url}`)
    }

    // Bail before buffering a server-declared oversize body.
    const declaredLen = Number(response.headers.get('content-length') || '0')
    if (declaredLen > MAX_RAW_HTML_BYTES * 4) {
      void response.body?.cancel().catch(() => {})
      return errorResult(`Response too large (${Math.round(declaredLen / 1024 / 1024)} MB) for ${url} — fetch a more specific URL.`)
    }

    const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
    const html = contentType.includes('text/html') || contentType.includes('application/xhtml')
    // Only HTML needs the larger buffer for extracting the article.
    const { text: body, truncated: bodyTruncated } = await readCapped(response, html ? MAX_RAW_HTML_BYTES : MAX_CONTENT_BYTES, signal)
    signal.throwIfAborted()
    let content = html ? await convertHtml(body, signal, MAX_CONTENT_BYTES) : body
    // Invalid UTF-8 can decode to more bytes than were read from the wire.
    const overflow = content.length > MAX_CONTENT_BYTES || Buffer.byteLength(content) > MAX_CONTENT_BYTES
    if (overflow || (!html && bodyTruncated)) {
      if (overflow) {
        const prefix = Buffer.allocUnsafe(MAX_CONTENT_BYTES)
        content = prefix.toString('utf8', 0, prefix.write(content))
      }
      content += `\n\n[Content truncated at ${Math.round(MAX_CONTENT_BYTES / 1024)}KB]`
    } else if (bodyTruncated) {
      content += `\n\n[Response body truncated at ${MAX_RAW_HTML_BYTES / 1024 / 1024} MB before extraction; the rest of the page is missing]`
    }

    return textResult(
      `URL: ${parsedUrl.toString()}\n` +
      `Prompt: ${prompt}\n\n` +
      `--- Content ---\n${content}`
    )
  } catch (err: unknown) {
    if (context?.signal?.aborted) return errorResult('Interrupted by user')
    const transport = transportFailure(err)
    if (transport) return errorResult(`Failed to fetch ${url}: ${transport}`)
    const msg = errorText(err)
    if (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError') || msg.includes('timeout')) {
      return errorResult(`Request timed out fetching ${url}`)
    }
    return errorResult(`Failed to fetch ${url}: ${msg}`)
  }
}
