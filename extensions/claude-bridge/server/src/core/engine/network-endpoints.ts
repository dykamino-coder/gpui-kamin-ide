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
): NetworkEndpoint {
  return {
    url: `https://${url}`,
    purpose,
    required: true,
    actor: 'server',
    method,
    expectedStatuses,
    ...(method === 'POST' ? { body: '{}' } : {}),
  }
}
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
  if (mode === 'apikey') return [endpoint('api.openai.com/v1/models', 'Model API using the configured API key', [401])]
  if (mode !== 'chatgpt') return [unknown()]
  return [
    endpoint('auth.openai.com/oauth/token', 'Exchange and refresh the account token', [400, 401], 'POST'),
    endpoint('chatgpt.com/backend-api/codex/models', 'Subscription models and account limits', [401]),
  ]
}

export function antigravityEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.GEMINI_API_KEY,
): NetworkEndpoint[] {
  if (apiKey?.trim())
    return [endpoint('generativelanguage.googleapis.com/v1beta/models', 'Gemini API key models', [400, 401])]
  const endpoints = [
    {
      ...endpoint('accounts.google.com/o/oauth2/v2/auth', 'Google account selection', []),
      actor: 'admin-browser' as const,
    },
    endpoint('oauth2.googleapis.com/token', 'Exchange and refresh the Google account token', [400], 'POST'),
    endpoint('www.googleapis.com/oauth2/v1/tokeninfo', 'Google account and token information', [400]),
  ]
  if (state.auth_method === 'consumer')
    endpoints.push(
      endpoint(
        'daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        'Personal account models and limits',
        [401],
        'POST',
      ),
    )
  else if (state.auth_method === 'business')
    endpoints.push(
      endpoint(
        'cloudcode-pa.googleapis.com/v1internal:loadCodeAssist',
        'Business account models and limits',
        [401],
        'POST',
      ),
    )
  else endpoints.push(unknown())
  return endpoints
}

export function claudeEndpoints(
  state: Record<string, unknown>,
  apiKey = process.env.ANTHROPIC_API_KEY,
): NetworkEndpoint[] {
  const endpoints = [endpoint('api.anthropic.com/v1/messages', 'Model API, profile and usage limits', [401], 'POST')]
  const oauth = state.claudeAiOauth as { scopes?: unknown } | undefined
  if (oauth && typeof oauth === 'object' && Array.isArray(oauth.scopes)) {
    endpoints.push({
      ...endpoint('claude.com/cai/oauth/authorize', 'Account sign-in in your browser', []),
      actor: 'admin-browser',
    })
    endpoints.push(
      endpoint('platform.claude.com/v1/oauth/token', 'Exchange and refresh the account token', [400, 401], 'POST'),
    )
    if (Array.isArray(oauth.scopes) && oauth.scopes.includes('user:mcp_servers'))
      endpoints.push({
        ...endpoint('mcp-proxy.anthropic.com/v1/mcp/network-check', 'Cloud connectors', [401]),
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
