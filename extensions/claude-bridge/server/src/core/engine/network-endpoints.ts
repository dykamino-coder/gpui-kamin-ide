// Runtime operations of the installed CLIs; no credential is sent by probes.
import { readFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { NetworkEndpoint } from '../../shared/network-check'
import type { NetworkTransport } from '../network/transport'

export interface EngineNetworkDriver {
  endpoints: () => Promise<readonly NetworkEndpoint[]>
  transport: () => Promise<NetworkTransport>
}

function endpoint(
  url: string,
  purpose: string,
  expectedStatuses: number[],
  method: 'GET' | 'POST' = 'GET',
  responseChecks: NonNullable<NetworkEndpoint['responseChecks']> = [],
): NetworkEndpoint {
  return {
    url: `https://${url}`,
    purpose,
    required: true,
    actor: 'server',
    method,
    expectedStatuses,
    responseChecks,
    headers: method === 'POST' ? { 'Content-Type': 'application/json' } : {},
    ...(method === 'POST' ? { body: '{}' } : {}),
  }
}
const check = (path: string, value: string | number, contains = false) => ({ path, value, contains })
const openaiError = [check('error.type', 'invalid_request_error')]
const anthropicAuth = [check('type', 'error'), check('error.type', 'authentication_error')]
const googleAuth = [
  check('error.status', 'UNAUTHENTICATED'),
  check('error.details.0.domain', 'googleapis.com'),
  check('error.details.0.metadata.service', 'cloudcode-pa.googleapis.com'),
]
const unknown = (): NetworkEndpoint => ({
  url: '',
  purpose: 'Read the CLI account configuration to select its model service',
  required: false,
  actor: 'server',
  method: 'GET',
  expectedStatuses: [],
  notice: 'Account mode not determined',
})

async function accountState(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export function codexEndpoints(state: Record<string, unknown>): NetworkEndpoint[] {
  // Explicit auth_mode has the same precedence as Codex's auth manager.
  const tokens =
    state.tokens && typeof state.tokens === 'object' && !Array.isArray(state.tokens)
      ? (state.tokens as Record<string, unknown>)
      : undefined
  const hasTokens =
    tokens &&
    ['access_token', 'id_token', 'refresh_token'].some(
      (key) => typeof tokens[key] === 'string' && (tokens[key] as string).trim(),
    )
  const mode =
    state.auth_mode ??
    (typeof state.OPENAI_API_KEY === 'string' && state.OPENAI_API_KEY.trim()
      ? 'apikey'
      : hasTokens
        ? 'chatgpt'
        : undefined)
  if (mode === 'apikey')
    return [
      endpoint('api.openai.com/v1/models', 'Model list authentication', [401], 'GET', [
        ...openaiError,
        check('error.message', 'Missing bearer authentication', true),
      ]),
    ]
  if (mode !== 'chatgpt') return [unknown()]
  return [
    endpoint(
      'auth.openai.com/api/accounts/deviceauth/usercode',
      'Device authorization endpoint (safe method check)',
      [405],
      'GET',
      [...openaiError, check('error.message', 'GET /deviceauth/usercode', true)],
    ),
    endpoint('auth.openai.com/api/accounts/deviceauth/token', 'Device token polling validation', [400], 'POST', [
      ...openaiError,
      check('error.message', 'device_auth_id', true),
    ]),
    endpoint('auth.openai.com/oauth/token', 'Account token grant validation', [400], 'POST', [
      ...openaiError,
      check('error.code', 'missing_required_parameter'),
      check('error.param', 'grant_type'),
    ]),
    endpoint('chatgpt.com/backend-api/codex/models', 'Subscription model list authentication', [401], 'GET', [
      check('detail', 'Unauthorized'),
    ]),
  ]
}

export function antigravityEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.GEMINI_API_KEY,
): NetworkEndpoint[] {
  if (apiKey?.trim())
    return [
      endpoint('generativelanguage.googleapis.com/v1beta/models', 'Gemini model list authentication', [403], 'GET', [
        check('error.status', 'PERMISSION_DENIED'),
        check('error.details.0.reason', 'ACCESS_DENIED'),
        check('error.details.0.domain', 'googleapis.com'),
        check('error.details.0.metadata.service', 'generativelanguage.googleapis.com'),
      ]),
    ]
  const endpoints = [
    {
      ...endpoint('accounts.google.com/o/oauth2/auth', 'Google account selection', []),
      actor: 'admin-browser' as const,
    },
    endpoint('oauth2.googleapis.com/token', 'Google token grant validation', [400], 'POST', [
      check('error', 'unsupported_grant_type'),
    ]),
    endpoint('www.googleapis.com/oauth2/v1/tokeninfo', 'Google token information validation', [400], 'GET', [
      check('error', 'invalid_token'),
    ]),
  ]
  if (state.auth_method === 'consumer')
    endpoints.push(
      endpoint(
        'daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        'Personal account setup authentication',
        [401],
        'POST',
        googleAuth,
      ),
    )
  else if (state.auth_method === 'business')
    endpoints.push(
      endpoint(
        'cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        'Business account setup authentication',
        [401],
        'POST',
        googleAuth,
      ),
    )
  else endpoints.push(unknown())
  return endpoints
}

export function claudeEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.ANTHROPIC_API_KEY,
): NetworkEndpoint[] {
  const messages = endpoint(
    'api.anthropic.com/v1/messages',
    'Model request authentication',
    [401],
    'POST',
    anthropicAuth,
  )
  messages.headers = { ...messages.headers, 'Anthropic-Version': '2023-06-01' }
  const endpoints = [messages]
  const oauth = state.claudeAiOauth as { scopes?: unknown } | undefined
  if (oauth && typeof oauth === 'object' && Array.isArray(oauth.scopes)) {
    endpoints.push({
      ...endpoint('claude.com/cai/oauth/authorize', 'Account sign-in in your browser', []),
      actor: 'admin-browser',
    })
    endpoints.push(
      endpoint('platform.claude.com/v1/oauth/token', 'Account token grant validation', [400], 'POST', [
        check('type', 'error'),
        ...openaiError,
        check('error.message', 'Unsupported grant_type', true),
      ]),
    )
    if (Array.isArray(oauth.scopes) && oauth.scopes.includes('user:mcp_servers'))
      endpoints.push({
        ...endpoint(
          'mcp-proxy.anthropic.com/v1/mcp/network-check',
          'Cloud connector authentication',
          [401],
          'GET',
          anthropicAuth,
        ),
        required: false,
      })
  } else if (!apiKey?.trim()) endpoints.push(unknown())
  return endpoints
}

export const claudeNetwork: EngineNetworkDriver = {
  endpoints: async () =>
    claudeEndpoints(
      await accountState(
        path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json'),
      ),
    ),
  transport: async () => (await import('../network/transport')).claudeTransport(),
}
export const codexNetwork: EngineNetworkDriver = {
  endpoints: async () => {
    const { defaultCodexHome } = await import('../codex/codex-home')
    return codexEndpoints(await accountState(path.join(defaultCodexHome(), 'auth.json')))
  },
  transport: async () => (await import('../network/transport')).codexTransport(),
}
export const antigravityNetwork: EngineNetworkDriver = {
  endpoints: async () => {
    const { defaultAntigravityHome } = await import('../pty/antigravity-home')
    return antigravityEndpoints(
      await accountState(path.join(defaultAntigravityHome(), '.gemini/antigravity-cli/antigravity-oauth-token')),
    )
  },
  transport: async () => (await import('../network/transport')).antigravityTransport(),
}
