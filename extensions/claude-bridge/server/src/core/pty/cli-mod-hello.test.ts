// The module reads commands only from /poll answers (cli-mod/hooks/transport.js):
// a command queued while its /hello is handled (the first message of a new chat,
// released by the readiness that /hello reports) must wait for the next poll.
import { afterEach, expect, it } from 'vitest'
import { Readable } from 'node:stream'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'

const transports: CliModTransport[] = []
afterEach(() => transports.splice(0).forEach((t) => t.dispose()))

/** One request through the transport's handler, without a socket. */
function call(transport: CliModTransport, route: string, extra: Record<string, unknown> = {}) {
  return new Promise<{ status: number; commands?: unknown[] }>((resolve) => {
    const body = JSON.stringify({
      protocol: 1,
      session: 'session-a',
      instance: 'one',
      version: CLI_MOD_VERSION,
      turnId: null,
      ...extra,
    })
    const req = Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST', url: route })
    let status = 0
    const res = {
      writableEnded: false,
      once: () => res,
      on: () => res,
      writeHead(code: number) {
        status = code
        return res
      },
      end(text?: string) {
        res.writableEnded = true
        resolve({ status, ...(text ? JSON.parse(text) : {}) })
        return res
      },
    }
    ;(transport as unknown as { server: import('node:http').Server }).server.emit('request', req, res)
  })
}

it('keeps a command queued while /hello is handled for the next poll', async () => {
  const transport = new CliModTransport('session-a')
  transports.push(transport)
  const fallback = () => {
    throw new Error('the command must not fall back')
  }
  // As in production: the readiness /hello reports releases the waiting message.
  let waiting = true
  transport.onTurn = () => {
    if (waiting) waiting = !transport.submit('first message', fallback, 'first')
  }
  const hello = await call(transport, '/hello')
  expect(hello).toEqual({ status: 200, commands: [] })
  const poll = await call(transport, '/poll')
  expect(poll.commands).toEqual([{ id: 1, kind: 'submit', text: 'first message', submissionId: 'first' }])
})
