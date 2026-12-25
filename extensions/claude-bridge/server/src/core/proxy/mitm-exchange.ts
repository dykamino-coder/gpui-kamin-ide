// One request of the CLI on its way through the proxy.
import type * as http from 'node:http'
import type { NativeMitmOptions } from './mitm-options'
import type { UpstreamPool } from './upstream-pool'

export const ANTHROPIC_HOST = 'api.anthropic.com'
const MESSAGES_PATH = '/v1/messages'

export interface MitmExchange {
  req: http.IncomingMessage
  res: http.ServerResponse
  opts: NativeMitmOptions
  /** Ends the upstream request: the CLI left, the user pressed Stop, or the delivery failed. */
  abort: AbortController
  /** The connections this request uses. */
  pool: UpstreamPool
}

/** A call of the model (or of its token counter), not another API of the host. */
export function isMessagesPost(req: http.IncomingMessage): boolean {
  return (req.url ?? '').startsWith(MESSAGES_PATH) && req.method === 'POST'
}

export function isTokenCount(req: http.IncomingMessage): boolean {
  return (req.url ?? '').includes('/count_tokens')
}
