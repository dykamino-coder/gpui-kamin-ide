// Runtime origins only; image installation and disabled services are excluded.
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { NetworkEndpoint } from '../../shared/network-check'
import type { NetworkTransport } from '../network/transport'

export interface EngineNetworkDriver {
  endpoints: () => Promise<readonly NetworkEndpoint[]>
  transport: () => Promise<NetworkTransport>
}

function endpoint(host: string, purpose: string): NetworkEndpoint {
  return { url: `https://${host}/`, purpose, required: true }
}

async function accountState(file: string): Promise<Record<string, unknown>> {
  try {
    const value: unknown = JSON.parse(await readFile(file, 'utf8'))
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
  } catch {
    // Missing, rotating or unreadable credentials never imply a signed-in mode.
    return {}
  }
}

export function codexEndpoints(state: Record<string, unknown>): NetworkEndpoint[] {
  if (typeof state.OPENAI_API_KEY === 'string' && state.OPENAI_API_KEY.trim())
    return [endpoint('api.openai.com', 'Model API using the configured API key')]
  return [
    endpoint('auth.openai.com', 'Device sign-in and token refresh'),
    endpoint('chatgpt.com', 'Subscription models and account limits'),
  ]
}

export function antigravityEndpoints(state: Record<string, unknown>): NetworkEndpoint[] {
  const endpoints = [
    endpoint('accounts.google.com', 'Google account sign-in'),
    endpoint('oauth2.googleapis.com', 'Exchange and refresh the Google account token'),
    endpoint('www.googleapis.com', 'Google account and token information'),
  ]
  // Use the CLI's persisted discriminator, never email or token presence.
  // Unknown modes must not advertise unrelated inference backends.
  if (state.auth_method === 'consumer')
    endpoints.push(endpoint('daily-cloudcode-pa.googleapis.com', 'Personal account models and limits'))
  return endpoints
}

export const claudeNetwork: EngineNetworkDriver = {
  endpoints: async () => [
    endpoint('api.anthropic.com', 'Model API, usage limits and account flags'),
    endpoint('claude.com', 'Account sign-in using the authorization code flow'),
    endpoint('platform.claude.com', 'Exchange and refresh the account token'),
  ],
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
