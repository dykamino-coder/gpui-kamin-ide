// The console socket's wire: the first frame names it, the server answers or refuses.
import { describe, expect, it } from 'vitest'
import { WIRE, readWireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { readTerminalServerFrame } from '@kamin/bridge-contracts/dashboard-wire'
import { connect } from './terminal-fixture.test-support'

const sent = (ws: { send: { mock: { calls: unknown[][] } } }) =>
  ws.send.mock.calls.map(([frame]) => JSON.parse(String(frame)))

describe('console wire', () => {
  it('answers a console that names its wire and serves a 1.0.182 console without an answer', async () => {
    const named = await connect('?engine=claude&command=interactive')
    named.ws.emit('message', JSON.stringify({ type: 'resize', cols: 80, rows: 24, wire: WIRE.console }))
    named.ws.emit('message', JSON.stringify({ type: 'resize', cols: 81, rows: 24 }))
    expect(sent(named.ws)).toEqual([{ type: 'wire', wire: WIRE.console }])
    expect(readTerminalServerFrame(JSON.stringify(sent(named.ws)[0]))).toEqual({ type: 'wire', wire: WIRE.console })
    named.ws.emit('close')
    const older = await connect('?engine=claude&command=interactive')
    older.ws.emit('message', JSON.stringify({ type: 'resize', cols: 80, rows: 24 }))
    expect(sent(older.ws)).toEqual([])
    older.ws.emit('close')
  })

  it('refuses a wire it cannot read with an error every console shows, typed, and closes', async () => {
    const { ws, pty } = await connect('?engine=claude&command=interactive')
    ws.emit('message', JSON.stringify({ type: 'resize', cols: 80, rows: 24, wire: 0 }))
    ws.emit('message', JSON.stringify({ type: 'input', data: 'not typed' }))
    const [frame] = sent(ws)
    expect(frame).toMatchObject({ type: 'error' })
    expect(frame.data).toMatch(/^Bridge console wire/)
    expect(readWireRefusal(frame.refusal)).toMatchObject({ channel: 'console', theirs: 0 })
    expect(ws.close).toHaveBeenCalledWith(4002, 'Console wire refused')
    expect(pty.write).not.toHaveBeenCalled()
    ws.emit('close')
  })
})
