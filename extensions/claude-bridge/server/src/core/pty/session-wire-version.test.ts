import { describe, expect, it } from 'vitest'
import { WIRE, readWireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { refuseWire } from './session-wire-version'
import { SESSION_PROTOCOLS } from './client-elicitation'

function socket() {
  const sent: Record<string, unknown>[] = []
  return { sent, readyState: 1, send: (data: string) => void sent.push(JSON.parse(data)) }
}

describe('session wire of an opening frame', () => {
  it('admits a 1.0.182 client (no number), its own wire and a newer one, and answers with the agreed number', () => {
    const ws = socket()
    for (const offered of [undefined, WIRE.session, WIRE.session + 1]) expect(refuseWire(ws, offered)).toBe(false)
    expect(ws.sent).toEqual([])
    expect(SESSION_PROTOCOLS.wire).toBe(WIRE.session)
  })

  it('refuses a wire it cannot read with a typed session error that stops retries', () => {
    const ws = socket()
    expect(refuseWire(ws, 0)).toBe(true)
    const frame = ws.sent[0]!
    expect(frame).toMatchObject({ type: 'session:error', fatal: true, retry: false })
    expect(readWireRefusal(frame.wireRefused)).toMatchObject({ channel: 'session', theirs: 0 })
    expect(frame.error).toMatch(/^Bridge session wire/)
  })
})
