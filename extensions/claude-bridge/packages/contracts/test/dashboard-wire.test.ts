import { describe, expect, it } from 'vitest'
import {
  encodeDashboardFrame,
  readDashboardClientFrame,
  readDashboardServerFrame,
  readTerminalClientFrame,
  readTerminalServerFrame,
  sendTerminalFrame,
} from '../dashboard-wire'

describe('dashboard sockets', () => {
  it('reads the frames a 1.0.181 dashboard sends on the feed', () => {
    expect(readDashboardClientFrame('{"type":"dashboard:resync"}')).toEqual({ type: 'dashboard:resync' })
    // Sign-in off: the dashboard has no session token and sends null.
    expect(readDashboardClientFrame('{"type":"commands:subscribe","token":null}')).toEqual({ type: 'commands:subscribe', token: null })
    expect(readDashboardClientFrame('{"type":"commands:stop","sessionId":"s","id":"c1"}')).toMatchObject({ id: 'c1' })
    expect(readDashboardClientFrame('{"type":"commands:stop","sessionId":"s"}')).toBeNull()
    expect(readDashboardClientFrame('{"type":"synthetic"}')).toBeNull()
    expect(readDashboardClientFrame('not json')).toBeNull()
  })

  it('reads feed frames and refuses a stamp or number that is not a number', () => {
    const init = encodeDashboardFrame({ type: 'init', seq: 3, data: {}, timestamp: 1 })
    expect(readDashboardServerFrame(init)).toEqual({ type: 'init', seq: 3, data: {}, timestamp: 1 })
    expect(readDashboardServerFrame('{"type":"session:updated","seq":"4","data":{}}')).toBeNull()
    expect(readDashboardServerFrame('{"type":"session:updated","data":{},"timestamp":"now"}')).toBeNull()
  })

  it('reads console frames both ways', () => {
    expect(readTerminalClientFrame('{"type":"input","data":"ls\\r","user":true}')).toEqual({ type: 'input', data: 'ls\r', user: true })
    expect(readTerminalClientFrame('{"type":"input","data":"\\u001b[I"}')).toEqual({ type: 'input', data: '\u001b[I' })
    expect(readTerminalClientFrame('{"type":"resize","cols":80,"rows":"24"}')).toBeNull()
    expect(readTerminalClientFrame('{"type":"drawn","total":4096}')).toEqual({ type: 'drawn', total: 4096 })
    expect(readTerminalServerFrame('{"type":"exit","code":0}')).toEqual({ type: 'exit', code: 0 })
    expect(readTerminalServerFrame('{"type":"output"}')).toBeNull()
  })

  it('writes a console frame with the transport callback when given', () => {
    const sent: unknown[][] = []
    const done = () => {}
    sendTerminalFrame({ send: (...args: unknown[]) => { sent.push(args) } }, { type: 'output', data: 'x' }, done)
    expect(sent).toEqual([['{"type":"output","data":"x"}', done]])
  })
})
