import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BridgeSession, type SubmissionUpdate } from '../host.js'
import { fakeSockets } from './fake-socket.js'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('passes the original long message and file badge through live and snapshot receipts', () => {
  const net = fakeSockets()
  const chat = new BridgeSession({ serverUrl: 'https://bridge.example', token: 'tok', cwd: '/work', socket: net.factory })
  const rows: SubmissionUpdate[] = []
  chat.onReceipt((row) => rows.push(row))
  chat.connect()
  const socket = net.latest()
  socket.open()
  socket.frame({ type: 'session:created', sessionId: 's1', submissionWire: 1 })
  const original = 'My original message\n' + '日本 café\n'.repeat(4000) + 'LAST LINE\n'
  const id = chat.submit(original, { original: { text: original, attachments: [] } })!
  expect(socket.last('session:submitText')).toMatchObject({ data: original, submissionContext: { original: { text: original } } })
  for (const snapshot of [false, true]) {
    socket.frame({ type: 'session:submission', sessionId: 's1', id, text: original, sentAsFile: true, state: 'read', snapshot })
    expect(rows.at(-1)).toMatchObject({ id, text: original, sentAsFile: true, state: 'read', snapshot })
    expect(rows.at(-1)?.text).not.toContain('Please read full file')
  }
  chat.close()
})
