// The Bridge HTTP API's wire: a request names it in X-Bridge-Wire (absent: 1,
// a client of 1.0.182), every answer carries the agreed number, and a number
// this server cannot read is refused with a typed body.
import type { MiddlewareHandler } from 'hono'
import { WIRE, WIRE_HEADER, agreeWire } from '@kamin/bridge-contracts/wire-versions'

export const httpWire: MiddlewareHandler = async (c, next) => {
  const agreed = agreeWire('http', c.req.header(WIRE_HEADER))
  if (!agreed.ok) {
    c.header(WIRE_HEADER, String(WIRE.http))
    return c.json({ error: agreed.refusal.message, wireRefused: agreed.refusal }, 400)
  }
  await next()
  try {
    c.header(WIRE_HEADER, String(agreed.version))
  } catch {
    // A response whose headers cannot change (a proxied stream) goes as it is.
  }
}
