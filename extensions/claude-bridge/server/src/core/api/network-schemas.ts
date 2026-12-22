import { z } from 'zod'
import type { NetworkCustomSnapshot, NetworkSnapshot } from '../../shared/network-check'

const str = z.string()
const num = z.number()
const bool = z.boolean()
const nullableString = str.nullable()
const networkRoute = z.object({
  enabled: bool,
  address: nullableString,
  source: str,
  applies: bool,
  tlsVerify: bool,
  chain: str.optional(),
})
export const networkSnapshot = z.object({
  id: nullableString,
  running: bool,
  startedAt: nullableString,
  finishedAt: nullableString,
  currentProxy: networkRoute,
  groups: z.array(
    z.object({
      id: str,
      name: str,
      icon: z.object({ paths: z.array(str) }).nullable(),
      route: networkRoute,
      rows: z.array(
        z.object({
          id: str,
          url: str,
          purpose: str,
          required: bool,
          actor: z.enum(['server', 'admin-browser']),
          method: z.enum(['GET', 'POST']),
          expectedStatuses: z.array(num),
          responseChecks: z
            .array(z.object({ path: str, value: z.union([str, num]), contains: bool.optional() }))
            .optional(),
          headers: z.record(str, str).optional(),
          body: str.optional(),
          notice: str.optional(),
          anyResponse: bool.optional(),
          route: networkRoute,
          state: z.enum(['idle', 'queued', 'running', 'done']),
          result: z
            .object({
              reachable: bool,
              stage: z.enum([
                'Configuration',
                'Proxy DNS',
                'Proxy TCP',
                'Proxy TLS',
                'Proxy CONNECT',
                'DNS',
                'TCP',
                'TLS',
                'HTTP',
              ]),
              code: nullableString,
              error: nullableString,
              status: num.nullable(),
              elapsedMs: num,
              checkedAt: str,
              dns: str,
              tcp: bool,
              tls: bool.nullable(),
              certificate: z
                .object({
                  subject: str,
                  issuer: str,
                  validFrom: str,
                  validTo: str,
                  fingerprint: str,
                  authorized: bool,
                  error: nullableString,
                })
                .nullable(),
            })
            .nullable(),
        }),
      ),
    }),
  ),
}) satisfies z.ZodType<NetworkSnapshot>
export const networkCustomSnapshot = networkSnapshot.extend({
  address: nullableString,
}) satisfies z.ZodType<NetworkCustomSnapshot>
