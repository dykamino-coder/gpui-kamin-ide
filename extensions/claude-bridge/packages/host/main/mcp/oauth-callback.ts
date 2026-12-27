import { createServer, type Server } from 'http'

interface CallbackResult {
  server: Server
  port: number
  codePromise: Promise<{ code: string; state: string }>
}

/**
 * Start a short-lived HTTP server that waits for the OAuth redirect.
 * Rejects on state mismatch. Caller is responsible for `server.close()`.
 */
export function startCallbackServer(
  port: number,
  expectedState: string,
): Promise<CallbackResult> {
  return new Promise((resolveOuter, rejectOuter) => {
    let codeResolve: (value: { code: string; state: string }) => void
    let codeReject: (err: Error) => void
    const codePromise = new Promise<{ code: string; state: string }>((res, rej) => {
      codeResolve = res
      codeReject = rej
    })

    const server = createServer((req, res) => {
      try {
        if (!req.url || !req.url.startsWith('/callback')) {
          res.writeHead(404).end('Not found')
          return
        }
        const u = new URL(req.url, 'http://localhost')
        const code = u.searchParams.get('code')
        const state = u.searchParams.get('state')
        const error = u.searchParams.get('error')

        if (error) {
          res.writeHead(400, { 'Content-Type': 'text/html' })
          res.end(renderCallbackHtml(`Authorization failed: ${error}`))
          codeReject(new Error(`OAuth error: ${error}`))
          return
        }
        if (!code || !state) {
          res.writeHead(400, { 'Content-Type': 'text/html' })
          res.end(renderCallbackHtml('Missing code or state parameter'))
          codeReject(new Error('Missing code or state in callback'))
          return
        }
        if (state !== expectedState) {
          res.writeHead(400, { 'Content-Type': 'text/html' })
          res.end(renderCallbackHtml('State mismatch — request rejected'))
          codeReject(new Error('State mismatch'))
          return
        }

        res.writeHead(200, { 'Content-Type': 'text/html' })
        res.end(renderCallbackHtml('Authorization complete. You can close this window.'))
        codeResolve({ code, state })
      } catch (err) {
        res.writeHead(500).end('Server error')
        codeReject(err instanceof Error ? err : new Error(String(err)))
      }
    })

    server.on('error', (err) => {
      rejectOuter(err)
      codeReject(err)
    })

    // Suppress unhandled-rejection warnings if the browser callback fires
    // before the caller has had a chance to `await codePromise`. The real
    // await inside `authorize()` still receives the rejection.
    codePromise.catch(() => { /* noop */ })

    server.listen(port, '127.0.0.1', () => {
      const addr = server.address()
      const actualPort = typeof addr === 'object' && addr ? addr.port : port
      resolveOuter({ server, port: actualPort, codePromise })
    })
  })
}

function renderCallbackHtml(message: string): string {
  const safe = message.replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]!))
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><title>KBridge</title>
<style>body{font-family:system-ui,-apple-system,sans-serif;background:#1e1e2e;color:#cdd6f4;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}
.card{background:#181825;border:1px solid #313244;border-radius:12px;padding:32px;max-width:420px;text-align:center}
h1{margin:0 0 8px;font-size:18px}p{margin:0;color:#a6adc8;font-size:14px}</style>
</head><body><div class="card"><h1>KBridge</h1><p>${safe}</p></div></body></html>`
}
