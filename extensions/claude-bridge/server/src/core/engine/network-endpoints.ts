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
/** Before sign-in every account type's hosts are listed, so a firewall can be opened in advance. */
const forAccountType = (rows: readonly NetworkEndpoint[], accounts: string): NetworkEndpoint[] =>
  rows.map((row) => ({ ...row, purpose: `${row.purpose}; needed for ${accounts}` }))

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
  if (mode === 'apikey') return codexKeyEndpoints()
  if (mode === 'chatgpt') return codexAccountEndpoints()
  return [
    ...forAccountType(codexKeyEndpoints(), 'API key accounts'),
    ...forAccountType(codexAccountEndpoints(), 'ChatGPT accounts'),
  ]
}

const codexKeyEndpoints = (): NetworkEndpoint[] => [
  // Codex rust-v0.170.0: model-provider-info/src/lib.rs, OpenAI /v1 provider; Bridge network-verdict.ts CODEX_HOSTS.
  endpoint('api.openai.com/v1/models', 'Model list authentication', [401], 'GET', [
    ...openaiError,
    check('error.message', 'Missing bearer authentication', true),
  ]),
]

function codexAccountEndpoints(): NetworkEndpoint[] {
  return [
    // Codex login/src/device_code_auth.rs POST /deviceauth/usercode issues a code.
    // Deliberately use GET/405 to check that handler without creating login state.
    {
      ...endpoint(
        'auth.openai.com/api/accounts/deviceauth/usercode',
        'Device authorization endpoint (safe method check)',
        [405],
        'GET',
        [...openaiError, check('error.message', 'GET /deviceauth/usercode', true)],
      ),
      displayLabel: 'Sign-in code',
    },
    // Codex login/src/device_code_auth.rs: POST /api/accounts/deviceauth/token.
    {
      ...endpoint('auth.openai.com/api/accounts/deviceauth/token', 'Device token polling validation', [400], 'POST', [
        ...openaiError,
        check('error.message', 'device_auth_id', true),
      ]),
      displayLabel: 'Token polling',
    },
    // Codex login/src/server.rs: POST /oauth/token (authorization-code exchange).
    {
      ...endpoint('auth.openai.com/oauth/token', 'Account token grant validation', [400], 'POST', [
        ...openaiError,
        check('error.code', 'missing_required_parameter'),
        check('error.param', 'grant_type'),
      ]),
      displayLabel: 'Token exchange',
    },
    // Codex model-provider-info/src/lib.rs:475–492 and models_manager/manager.rs: GET /codex/models.
    endpoint('chatgpt.com/backend-api/codex/models', 'Subscription model list authentication', [401], 'GET', [
      check('detail', 'Unauthorized'),
      check('header.x-openai-proxy-wasm', 'v0.1'),
    ]),
  ]
}

export function antigravityEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.GEMINI_API_KEY,
): NetworkEndpoint[] {
  if (apiKey?.trim())
    return [
      // Installed agy 1.5.30 Gemini models service (generativelanguage.googleapis.com in the binary).
      endpoint('generativelanguage.googleapis.com/v1beta/models', 'Gemini model list authentication', [403], 'GET', [
        check('error.status', 'PERMISSION_DENIED'),
        check('error.details.0.reason', 'ACCESS_DENIED'),
        check('error.details.0.domain', 'googleapis.com'),
        check('error.details.0.metadata.service', 'generativelanguage.googleapis.com'),
      ]),
    ]
  // Installed agy 1.5.30 (Dockerfile AGY_VERSION) file offsets: the model service base URLs
  // daily-cloudcode-pa at 0x8757abb (personal) and cloudcode-pa at 0x8721de3 (business).
  // Both answer an anonymous POST with 401 (measured 2026-12-17).
  const setup = (host: string, accounts: string) =>
    endpoint(
      `${host}/v1internal:loadCodeAssist`,
      `${accounts} account · Anonymous connectivity check only. Model access and region eligibility are untested.`,
      [401],
      'POST',
      googleAuth,
    )
  const personal = setup('daily-cloudcode-pa.googleapis.com', 'Personal')
  const business = setup('cloudcode-pa.googleapis.com', 'Business')
  const used = state.auth_method === 'consumer' ? personal : state.auth_method === 'business' ? business : null
  const model = (row: NetworkEndpoint, accounts: string): NetworkEndpoint =>
    used === null
      ? { ...row, purpose: `${row.purpose}; needed for ${accounts.toLowerCase()}`, displayLabel: accounts }
      : used === row
        ? { ...row, displayLabel: 'In use' }
        : { ...row, required: false, displayLabel: 'Other account type' }
  return [
    // Installed agy 1.5.30 OAuth URL at 0x8759a6b; browser-only.
    {
      ...endpoint('accounts.google.com/o/oauth2/auth', 'Google account selection', []),
      actor: 'admin-browser' as const,
    },
    // Installed agy 1.5.30 token URL at 0x8723d9b; anonymous 400 is generic (measured 2026-12-03).
    {
      ...endpoint('oauth2.googleapis.com/token', 'Google token grant validation', [400], 'POST', [
        check('error', 'unsupported_grant_type'),
        check('error_description', 'Invalid grant_type: '),
      ]),
      genericResponse: true,
    },
    // Installed agy 1.5.30 GET /oauth2/v3/tokeninfo at 0x877ea87 (fetchGrantedScopes).
    // Its anonymous 400 has no vendor-specific evidence.
    {
      ...endpoint('www.googleapis.com/oauth2/v3/tokeninfo', 'Google token information validation', [400], 'GET', [
        check('error_description', 'Either access_token, id_token, or token_handle required'),
      ]),
      genericResponse: true,
    },
    model(personal, 'Personal accounts'),
    model(business, 'Business accounts'),
  ]
}

export function claudeEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.ANTHROPIC_API_KEY,
): NetworkEndpoint[] {
  // Installed Claude Code 2.1.328: BASE_API_URL at 305970912, POST /v1/messages at 312361349.
  const messages = endpoint(
    'api.anthropic.com/v1/messages',
    'Model request authentication',
    [401],
    'POST',
    anthropicAuth,
  )
  messages.headers = { ...messages.headers, 'Anthropic-Version': '2023-06-01' }
  const endpoints: NetworkEndpoint[] = [messages]
  const oauth = state.claudeAiOauth as { scopes?: unknown } | undefined
  const signIn: NetworkEndpoint[] = [
    // Installed Claude Code OAuth authorize URL at 305970977, PKCE flow at 309357129.
    { ...endpoint('claude.com/cai/oauth/authorize', 'Account sign-in in your browser', []), actor: 'admin-browser' },
    // Installed Claude Code TOKEN_URL at 305970977, exchange/refresh at 309358166/309358933.
    endpoint('platform.claude.com/v1/oauth/token', 'Account token grant validation', [400], 'POST', [
      check('type', 'error'),
      ...openaiError,
      check('error.message', 'Unsupported grant_type', true),
    ]),
  ]
  if (oauth && typeof oauth === 'object' && Array.isArray(oauth.scopes)) {
    endpoints.push(...signIn)
    if (Array.isArray(oauth.scopes) && oauth.scopes.includes('user:mcp_servers'))
      endpoints.push({
        // Installed Claude Code scope gate 321538348; /v1/mcp/{server_id} at 305971735.
        // An invalid public ID checks authentication only, never a real connector.
        ...endpoint(
          'mcp-proxy.anthropic.com/v1/mcp/network-check',
          'Cloud connector authentication',
          [401],
          'GET',
          anthropicAuth,
        ),
        required: false,
      })
  } else if (!apiKey?.trim()) endpoints.push(...forAccountType(signIn, 'subscription accounts'))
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
