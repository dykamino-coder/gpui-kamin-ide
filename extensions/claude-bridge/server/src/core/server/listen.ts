import type { IncomingMessage, Server } from 'node:http'
import type { Duplex } from 'node:stream'
import { createAdaptorServer } from '@hono/node-server'
import { setHttpTimeouts } from './http-timeouts'

type Answer = Parameters<typeof createAdaptorServer>[0]['fetch']

const starting: Answer = () =>
  new Response('{"status":"starting"}', {
    status: 503,
    headers: { 'content-type': 'application/json', 'retry-after': '5' },
  })

const refuseUpgrade = (_request: IncomingMessage, socket: Duplex): void =>
  void socket.end('HTTP/1.1 503 Service Unavailable\r\nRetry-After: 5\r\nConnection: close\r\n\r\n')

const REASONS: Record<string, string> = {
  EADDRINUSE: 'the port is taken by another program, perhaps by another Bridge. Stop it or choose another port',
  EACCES: 'this user may not open the port. Choose another port',
  EADDRNOTAVAIL: 'this computer does not have the address. Choose another host',
}

/** Takes the server's port, or fails with the reason. The database can take a
 *  minute or more to open (a large WAL left by a crash), so until `ready` every
 *  request is answered with `503 starting`: health checks and clients see a
 *  live, starting server. The port is never given back in between. */
export async function listen(port: number, host: string): Promise<{ server: Server; ready(app: Answer): void }> {
  let answer = starting
  const server = createAdaptorServer({ fetch: (request, env) => answer(request, env), hostname: host }) as Server
  setHttpTimeouts(server)
  server.on('upgrade', refuseUpgrade)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  }).catch((error: NodeJS.ErrnoException) => {
    const reason = REASONS[error.code ?? '']
    const options = '(--port, --host, CLAUDE_PROXY_PORT, CLAUDE_PROXY_HOST)'
    throw new Error(`Cannot listen on ${host}:${port}: ${reason ? `${reason} ${options}` : error.message}`, {
      cause: error,
    })
  })
  return {
    server,
    ready(app) {
      server.off('upgrade', refuseUpgrade)
      answer = app
    },
  }
}
