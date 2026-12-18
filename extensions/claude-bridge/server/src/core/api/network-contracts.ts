import { z } from 'zod'
import { operation as op, type Contract } from './contract'
import { networkCustomSnapshot, networkSnapshot } from './network-schemas'

const admin = { security: ['basicAuth', 'adminBearer'] }
export const networkContracts: Contract[] = [
  op(
    'GET',
    '/api/dashboard/network-check',
    'Read network inventory and current check progress',
    networkSnapshot,
    admin,
  ),
  op('POST', '/api/dashboard/network-check', 'Start or reuse the active bounded network check', networkSnapshot, {
    ...admin,
    statuses: [202],
    description:
      'Checks only registered addresses. Poll GET for per-address progress; concurrent starts reuse the active run. Credentials are never returned.',
  }),
  op(
    'GET',
    '/api/dashboard/network-check/custom',
    'Read the last check of an admin-typed address',
    networkCustomSnapshot,
    admin,
  ),
  op(
    'POST',
    '/api/dashboard/network-check/custom',
    'Check an admin-typed address once per route',
    networkCustomSnapshot,
    {
      ...admin,
      // A 400 refusal is the shared error shape ({ error }), not a snapshot.
      statuses: [202],
      body: z.object({ address: z.string() }),
      description:
        'Host, host:port or an http/https URL (a bare host means https://host/); anything else is refused with 400 and an error message. Probed with GET, no credentials and no body, through each engine route and the server route; any HTTP response means reachable. One custom run at a time; it does not replace the full check. Poll GET for progress.',
    },
  ),
]
