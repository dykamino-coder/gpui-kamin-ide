import http from 'node:http'
import type net from 'node:net'
import type { NetworkEndpoint } from '../../shared/network-check'

export interface ServiceResponse {
  status: number
  text: string
  headers: http.IncomingHttpHeaders
  body: string
}

/** Node's parser handles chunked bodies; neither redirects nor compression are requested. */
export function serviceResponse(
  socket: net.Socket,
  url: URL,
  endpoint: NetworkEndpoint,
  onStatus: (status: number) => void,
): Promise<ServiceResponse> {
  return new Promise((resolve, reject) => {
    const agent = new http.Agent({ keepAlive: false })
    agent.createConnection = () => socket
    const request = http.request(
      {
        host: url.hostname,
        port: url.port || (url.protocol === 'https:' ? 443 : 80),
        path: `${url.pathname || '/'}${url.search}`,
        method: endpoint.method,
        agent,
        maxHeaderSize: 32768,
        headers: {
          Host: url.host,
          'User-Agent': 'Bridge-Network-Check',
          ...endpoint.headers,
          ...(endpoint.body !== undefined ? { 'Content-Length': Buffer.byteLength(endpoint.body) } : {}),
          'Accept-Encoding': 'identity',
          Connection: 'close',
        },
      },
      (response) => {
        const status = response.statusCode || 0
        onStatus(status)
        const chunks: Buffer[] = []
        let size = 0
        response.on('data', (chunk: Buffer) => {
          size += chunk.length
          if (size > 65536) {
            request.destroy(Object.assign(new Error('Service response exceeds 64 KiB'), { code: 'HTTP_BODY_LIMIT' }))
          } else chunks.push(chunk)
        })
        response.once('error', reject)
        response.once('end', () =>
          resolve({
            status,
            text: response.statusMessage || '',
            headers: response.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        )
      },
    )
    request.once('error', reject)
    request.end(endpoint.body || '')
  })
}

export function serviceAnswered(endpoint: NetworkEndpoint, response: ServiceResponse): boolean {
  if (!endpoint.expectedStatuses.includes(response.status) || !endpoint.responseChecks?.length) return false
  let body: unknown
  try {
    body = JSON.parse(response.body)
  } catch {
    return false
  }
  return endpoint.responseChecks.every((check) => {
    const value = check.path
      .split('.')
      .reduce<unknown>(
        (value, key) => (value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined),
        check.path.startsWith('header.') ? { header: response.headers } : body,
      )
    return check.contains ? typeof value === 'string' && value.includes(String(check.value)) : value === check.value
  })
}

/** Only error fields, never arbitrary account data or successful response bodies. */
export function serviceReason(response: ServiceResponse): string {
  try {
    const value = JSON.parse(response.body)
    const error = value?.error
    const fields = [
      typeof error === 'string' ? error : undefined,
      error?.type,
      error?.code,
      error?.status,
      error?.message,
      value?.error_description,
      typeof value?.detail === 'string' ? value.detail : undefined,
      error?.details?.[0]?.reason,
    ].filter((part): part is string | number => typeof part === 'string' || typeof part === 'number')
    return fields.join(' · ')
  } catch {
    // A bounded plain-text gateway error is useful, but HTML is not displayed.
    return response.headers['content-type']?.startsWith('text/plain') ? response.body : ''
  }
}
