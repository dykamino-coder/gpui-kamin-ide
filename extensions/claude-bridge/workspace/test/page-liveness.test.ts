import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import { PageLiveness } from '../src/page-liveness.js'

function page() {
  const calls: string[] = []
  const socket = Object.assign(new EventEmitter(), {
    readyState: WebSocket.OPEN,
    ping() { calls.push('ping') },
    terminate() { calls.push('terminate'); socket.emit('close', 1006, Buffer.from('')) },
  })
  return { socket: socket as unknown as WebSocket, calls }
}

test('a page is kept while it answers, and the reason of every other end is logged', t => {
  const warn = t.mock.method(console, 'warn', () => {})
  const logged = () => warn.mock.calls.map(call => String(call.arguments[0]))
  const liveness = new PageLiveness()
  const { socket, calls } = page()
  liveness.watch(socket)
  liveness.check(socket)
  socket.emit('pong')
  liveness.check(socket)
  assert.deepEqual(calls, ['ping', 'ping'])
  liveness.check(socket)
  assert.deepEqual(calls, ['ping', 'ping', 'terminate'])
  assert.deepEqual(logged(), ['[workspace] page connection closed: 1006, no answer to the last ping'])

  const closed = (code: number, reason: string) => {
    const other = page().socket
    liveness.watch(other)
    other.emit('close', code, Buffer.from(reason))
  }
  closed(1001, '')
  assert.equal(logged().length, 1)
  closed(1006, '')
  closed(4008, 'Client too slow')
  assert.deepEqual(logged().slice(1), [
    '[workspace] page connection closed: 1006, the connection broke',
    '[workspace] page connection closed: 4008, Client too slow',
  ])
})