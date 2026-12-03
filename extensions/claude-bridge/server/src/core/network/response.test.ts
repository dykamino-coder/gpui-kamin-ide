import { describe, expect, it } from 'vitest'
import { antigravityEndpoints, claudeEndpoints, codexEndpoints } from '../engine/network-endpoints'
import { serviceAnswered, serviceReason, type ServiceResponse } from './response'
import { sanitizeNetworkError } from './probe'

// Anonymous responses observed on the installed CLI working paths, not generated
// from the matcher definitions. No account, token or device code is a fixture.
const fixtures: Record<string, unknown> = {
  'api.anthropic.com/v1/messages': {
    type: 'error',
    error: { type: 'authentication_error', message: 'x-api-key header is required' },
  },
  'platform.claude.com/v1/oauth/token': {
    type: 'error',
    error: { type: 'invalid_request_error', message: 'Unsupported grant_type: None' },
  },
  'mcp-proxy.anthropic.com/v1/mcp/network-check': {
    type: 'error',
    error: { type: 'authentication_error', message: 'Invalid or missing authentication' },
  },
  'auth.openai.com/api/accounts/deviceauth/usercode': {
    error: { type: 'invalid_request_error', message: 'Invalid method for URL (GET /deviceauth/usercode)' },
  },
  'auth.openai.com/api/accounts/deviceauth/token': {
    error: { type: 'invalid_request_error', message: 'Missing device_auth_id and user_code' },
  },
  'auth.openai.com/oauth/token': {
    error: { type: 'invalid_request_error', code: 'missing_required_parameter', param: 'grant_type' },
  },
  'chatgpt.com/backend-api/codex/models': { detail: 'Unauthorized' },
  'api.openai.com/v1/models': {
    error: { type: 'invalid_request_error', message: 'Missing bearer authentication in header' },
  },
  'oauth2.googleapis.com/token': { error: 'unsupported_grant_type', error_description: 'Invalid grant_type: ' },
  'www.googleapis.com/oauth2/v1/tokeninfo': {
    error: 'invalid_token',
    error_description: 'Either access_token, id_token, or token_handle required',
  },
  'generativelanguage.googleapis.com/v1beta/models': {
    error: {
      code: 403,
      status: 'PERMISSION_DENIED',
      details: [
        {
          reason: 'ACCESS_DENIED',
          domain: 'googleapis.com',
          metadata: { service: 'generativelanguage.googleapis.com' },
        },
      ],
    },
  },
  ...Object.fromEntries(
    ['daily-cloudcode-pa.googleapis.com', 'cloudcode-pa.googleapis.com'].map((host) => [
      `${host}/v1internal:loadCodeAssist`,
      {
        error: {
          code: 401,
          status: 'UNAUTHENTICATED',
          details: [
            {
              reason: 'CREDENTIALS_MISSING',
              domain: 'googleapis.com',
              metadata: { service: 'cloudcode-pa.googleapis.com' },
            },
          ],
        },
      },
    ]),
  ),
}
const rows = [
  ...claudeEndpoints({ claudeAiOauth: { scopes: ['user:mcp_servers'] } }, ''),
  ...codexEndpoints({ auth_mode: 'chatgpt' }),
  ...codexEndpoints({ auth_mode: 'apikey' }),
  ...antigravityEndpoints({ auth_method: 'consumer' }, ''),
  ...antigravityEndpoints({ auth_method: 'business' }, ''),
  ...antigravityEndpoints({}, 'fixture'),
].filter((row) => row.actor === 'server')
const response = (status: number, body: unknown): ServiceResponse => ({
  status,
  text: '',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

describe.each(rows)('$url vendor evidence', (row) => {
  const url = new URL(row.url)
  const body = fixtures[`${url.hostname}${url.pathname}`]
  it('recognizes the observed service denial without credentials', () => {
    expect(body).toBeDefined()
    expect(serviceAnswered(row, response(row.expectedStatuses[0]!, body))).toBe(true)
  })
  it.each([200, 302, 403, 429, 500])('rejects a bare filter response HTTP %s', (status) => {
    expect(serviceAnswered(row, response(status, { error: 'Forbidden' }))).toBe(false)
  })
  it('rejects a wrong producer, HTML and an expected status alone', () => {
    for (const body of [{ error: { type: 'gateway_denial' } }, {}, '<html>Forbidden</html>'])
      expect(serviceAnswered(row, response(row.expectedStatuses[0]!, body))).toBe(false)
  })
})
it('extracts only bounded sanitized diagnostic fields and preserves MITM upstream causes', () => {
  const diagnostic = response(429, {
    error: { code: 429, message: `Bearer secret ${'x'.repeat(1000)}` },
    account: 'private-account',
  })
  const reason = sanitizeNetworkError(serviceReason(diagnostic))
  expect(reason.length).toBeLessThanOrEqual(600)
  expect(reason).not.toMatch(/secret|private-account/)
  expect(
    serviceReason({
      ...diagnostic,
      headers: { 'content-type': 'text/plain' },
      body: 'Bridge upstream error: certificate expired',
    }),
  ).toContain('certificate expired')
  expect(serviceReason({ ...diagnostic, body: '<html>secret</html>' })).toBe('')
})
