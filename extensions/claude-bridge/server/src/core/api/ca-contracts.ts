import { z } from 'zod'
import { operation as op, type Contract } from './contract'
import * as s from './schemas'

const admin = { security: ['basicAuth', 'adminBearer'] }
const caInfo = z.object({ subject: s.str, issuer: s.str, validFrom: s.str, validTo: s.str, fingerprint: s.str })

/** The corporate CA, uploaded or pasted in the dashboard. */
export const caContracts: Contract[] = [
  op(
    'POST',
    '/api/dashboard/proxy-settings/cert',
    'Store a corporate CA certificate, uploaded or pasted',
    s.proxy.extend({ path: s.str, certificates: z.array(caInfo) }),
    {
      ...admin,
      media: 'multipart/form-data',
      body: z.object({ cert: z.file().optional(), pem: z.string().optional() }),
      description:
        'Refuses a file without a certificate, a site (non-CA) certificate and an expired or not-yet-valid one.',
    },
  ),
  op(
    'GET',
    '/api/dashboard/proxy-settings/cert',
    'Read the stored CA certificate',
    z.object({ path: s.str.nullable(), certificates: z.array(caInfo), error: s.str.optional() }),
    admin,
  ),
]
