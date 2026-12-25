// The outer side of a session's proxy: takes the CLI's CONNECT and hands the
// socket on for TLS.
import { Buffer } from 'node:buffer'
import * as net from 'node:net'

const CONNECT_MAX_HEADER = 16 * 1024 // cap the pre-TLS CONNECT buffer (DoS guard)
const CONNECT_TIMEOUT_MS = 15_000 // a client that never completes CONNECT frees its fd
const CONNECT_LINE = /^CONNECT\s+(\S+)\s+HTTP\/1\.[01]$/i

function refuse(clientSock: net.Socket, status: string): void {
  try {
    clientSock.write(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\n\r\n`)
  } catch {
    /* gone */
  }
  clientSock.end()
}

export function createTunnelServer(onTunnel: (clientSock: net.Socket) => void): net.Server {
  return net.createServer((clientSock) => {
    let buffer = Buffer.alloc(0)
    // Idle-timeout ONLY the CONNECT phase; cleared before handoff so a live
    // multi-minute SSE tunnel is never killed by it. Without this a client that
    // opens a socket and never sends \r\n\r\n pins a file descriptor forever.
    clientSock.setTimeout(CONNECT_TIMEOUT_MS)
    clientSock.once('timeout', () => clientSock.destroy())
    const onData = (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk])
      // Bound the buffer: a client dribbling headers without a terminator would
      // otherwise grow the heap unbounded (indexOf rescans O(n) each chunk too).
      if (buffer.length > CONNECT_MAX_HEADER) {
        clientSock.removeListener('data', onData)
        refuse(clientSock, '431 Request Header Fields Too Large')
        return
      }
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      clientSock.removeListener('data', onData)
      const firstLine = buffer.toString('utf8', 0, end).split('\r\n', 1)[0] ?? ''
      if (!CONNECT_LINE.test(firstLine)) {
        refuse(clientSock, '405 Method Not Allowed')
        return
      }
      // Accepted: the live TLS tunnel (it can carry a >90s thinking stream)
      // must not be reaped by the CONNECT-phase timeout.
      clientSock.setTimeout(0)
      clientSock.write('HTTP/1.1 200 Connection established\r\n\r\n')
      const rest = buffer.subarray(end + 4)
      if (rest.length > 0) clientSock.unshift(rest)
      onTunnel(clientSock)
    }
    clientSock.on('data', onData)
    clientSock.on('error', () => {
      /* client drops happen, no log */
    })
  })
}
