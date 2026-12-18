import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { WIRE, WIRE_HEADER, readWireRefusal } from '@kamin/bridge-contracts/wire-versions'
import { httpWire } from './http-wire'

function app() {
  const api = new Hono()
  api.use('*', httpWire)
  api.get('/ok', (c) => c.json({ ok: true }))
  return api
}

describe('HTTP wire', () => {
  it('answers a 1.0.182 client (no header) and a named wire with the agreed number', async () => {
    for (const offered of [undefined, String(WIRE.http), String(WIRE.http + 1)]) {
      const answer = await app().request('/ok', { headers: offered ? { [WIRE_HEADER]: offered } : {} })
      expect(answer.status).toBe(200)
      expect(answer.headers.get(WIRE_HEADER)).toBe(String(WIRE.http))
    }
  })

  it('refuses a wire it cannot read with a typed body, before the route runs', async () => {
    const answer = await app().request('/ok', { headers: { [WIRE_HEADER]: 'zero' } })
    expect(answer.status).toBe(400)
    const body = (await answer.json()) as { error: string; wireRefused: unknown }
    expect(readWireRefusal(body.wireRefused)).toMatchObject({ channel: 'http', theirs: 'zero' })
    expect(body.error).toMatch(/^Bridge http wire/)
  })
})
