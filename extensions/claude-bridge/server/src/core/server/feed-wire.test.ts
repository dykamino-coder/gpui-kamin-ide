import { describe, expect, it, vi } from 'vitest'
import { WIRE, readWireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { feedWireRefused } from './feed-wire'

vi.mock('./feed-writes', () => ({ sendFeed: (ws: { send(json: string): void }, json: string) => ws.send(json) }))

function socket() {
  const sent: unknown[] = []
  return {
    readyState: 1,
    bufferedAmount: 0,
    sent,
    send: (json: string) => void sent.push(JSON.parse(json)),
    close: vi.fn(),
  }
}

describe('dashboard feed wire', () => {
  it('serves a 1.0.182 dashboard (no number) and one that names its wire', () => {
    for (const offered of [undefined, WIRE.dashboard, WIRE.dashboard + 1]) {
      const ws = socket()
      expect(feedWireRefused(ws, offered)).toBe(false)
      expect(ws.sent).toEqual([])
      expect(ws.close).not.toHaveBeenCalled()
    }
  })

  it('refuses a wire it cannot read with the typed refusal frame and closes', () => {
    const ws = socket()
    expect(feedWireRefused(ws, 0)).toBe(true)
    const [frame] = ws.sent as { type: string; refusal: unknown }[]
    expect(frame!.type).toBe('wire-refused')
    expect(readWireRefusal(frame!.refusal)).toMatchObject({ channel: 'dashboard', theirs: 0 })
    expect(ws.close).toHaveBeenCalledWith(4002, 'Dashboard wire refused')
  })
})
