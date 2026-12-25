// The Bridge HTTP API's wire: a request names it in X-Bridge-Wire (absent: 1,
// a client of 1.0.182), every answer carries the agreed number, and a number
// this server cannot read is refused with a typed body.
import type { Hono, MiddlewareHandler } from 'hono'
import { cors } from 'hono/cors'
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

/** What every request passes first: CORS, the security headers, the HTTP wire. */
export function useHttpEdge(app: Hono): void {
  // CORS — restricted to localhost origins
  app.use(
    '*',
    cors({
      origin: ['http://localhost:3456', 'http://localhost:5173', 'http://127.0.0.1:3456'],
      credentials: true,
      exposeHeaders: [WIRE_HEADER],
    }),
  )

  // Security headers
  app.use('*', async (c, next) => {
    await next()
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('X-Frame-Options', 'DENY')
  })

  // The HTTP wire of every request and answer (X-Bridge-Wire)
  app.use('*', httpWire)
}
