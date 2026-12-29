// ============================================================================
// Native MITM proxy — request-level via https.createServer + undici.fetch.
//
// The previous implementation byte-piped CLI's TLS over a hand-rolled
// `tls.connect({socket})` upstream, then parsed HTTP/1.1 manually to find
// SSE bodies. That path produced a TLS fingerprint distinct from undici
// (which Claude Code itself uses) and corp/CF occasionally RST'd it. It also
// hit known Node 22 ALPN/cipher negotiation bugs on `tls.connect` over a
// manually-passed socket.
//
// This shape is the same one Claude Code uses (src/utils/proxy.ts):
//   1. Outer `net.createServer` accepts CLI's CONNECT, ack 200, hand socket on
//      (mitm-tunnel.ts).
//   2. Inner `https.createServer` terminates CLI's TLS with a per-host leaf
//      cert minted from our trusted bridge CA (CLI trusts it via
//      NODE_EXTRA_CA_CERTS) and parses HTTP/1.1 requests for us (mitm-tls.ts).
//   3. Each request is re-issued via `undici.fetch` with an
//      EnvHttpProxyAgent / ProxyAgent dispatcher that handles ALPN h2
//      negotiation, corp-proxy CONNECT tunneling, mTLS, and CA bundles
//      (mitm-request.ts, upstream-pool.ts).
//   4. SSE responses (`text/event-stream`) go to the CLI while the chat's live
//      view observes them (mitm-sse-delivery.ts, mitm-live-view.ts); other
//      responses just pipe straight back (mitm-plain-response.ts).
// ============================================================================
import type * as http from 'node:http'
import * as https from 'node:https'
import type * as net from 'node:net'
import { warnLog } from '../logging'
import { getOrCreateBridgeCA } from './ca-store'
import { describeFetchError } from './fetch-error'
import type { NativeMitmOptions } from './mitm-options'
import { handleRequest } from './mitm-request'
import { leafContexts } from './mitm-tls'
import { createTunnelServer } from './mitm-tunnel'
import { acquirePool } from './upstream-pool'
import { bridgeUpgradePolicy, forwardUpgrade } from './upgrade-forward'

export interface NativeMitmHandle {
  port: number
  caCertPath: string
  stop: () => Promise<void>
  /** Abort every in-flight upstream request NOW (user pressed Stop). Ctrl+C to
   *  the CLI only stops the CLI's NEXT turn; the buffered SSE it already asked for
   *  keeps flushing until the CLI itself drops the socket. Aborting the upstream
   *  fetch here cancels that response immediately. */
  interrupt: () => void
}

export async function startNativeMitm(opts: NativeMitmOptions): Promise<NativeMitmHandle> {
  const ca = await getOrCreateBridgeCA()
  // Warm the pool up-front so the first CLI request doesn't pay for it.
  await acquirePool(opts.upstreamProxyUrl).catch(() => {
    /* deferred */
  })

  // Every in-flight upstream request, so interrupt() can cancel the streaming
  // response the moment the user hits Stop.
  const active = new Set<AbortController>()

  // ALPN advertised as h1.1 only; CLI's undici falls back gracefully on the
  // inner hop. The outer hop (us → anthropic via undici) negotiates h2 itself.
  const httpsServer = https.createServer({
    SNICallback: leafContexts(ca, opts.ptySessionId),
    ALPNProtocols: ['http/1.1'],
  })
  httpsServer.on('request', (req, res) => {
    void handleRequest(req, res, opts, active).catch((err) => refuse(res, err, opts.ptySessionId))
  })

  // WebSocket upgrades (Codex Responses) are spliced upstream under the same policy.
  httpsServer.on(
    'upgrade',
    (req, socket, head) => void forwardUpgrade(req, socket, head, bridgeUpgradePolicy(opts.upstreamProxyUrl)),
  )
  httpsServer.on('tlsClientError', (err: Error) => {
    // Common when CLI snaps a tab; not interesting unless a real handshake fails.
    const code = (err as { code?: string }).code
    if (code !== 'ECONNRESET' && code !== 'EPIPE')
      warnLog('[mitm] tlsClientError', { sessionId: opts.ptySessionId, code, msg: err.message })
  })

  const server = createTunnelServer((clientSock) => httpsServer.emit('connection', clientSock))
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject)
      resolve()
    })
  })

  return {
    port: (server.address() as net.AddressInfo).port,
    caCertPath: ca.certPath,
    interrupt: () => {
      for (const request of active) request.abort()
    },
    stop: async () => {
      await new Promise<void>((r) => server.close(() => r()))
      await new Promise<void>((r) => httpsServer.close(() => r()))
      // The upstream pool stays: it serves EVERY live session's proxy, and
      // closing it with one tab forced a TLS/H2 re-handshake on all the others.
      // It retires itself on a reset and on a CA change.
    },
  }
}

function refuse(res: http.ServerResponse, err: unknown, sessionId: string): void {
  // Name the REAL cause (err.cause chain), not undici's opaque "fetch failed".
  const error = describeFetchError(err)
  warnLog('[mitm] request handler crashed', { sessionId, error })
  try {
    if (res.headersSent) {
      res.destroy(err as Error)
      return
    }
    res.statusCode = 502
    res.setHeader('content-type', 'text/plain')
    res.end('Bridge upstream error: ' + error)
  } catch {
    /* socket already gone */
  }
}
