// Sources: Claude's official network-config, Codex CODEX_HOSTS, the pinned agy
// 1.5.20 binary's URL constants and Google's enterprise network allowlist.
// Updates are optional: a running CLI does not require its package registry.
import type { NetworkEndpoint } from '../../shared/network-check'
import type { NetworkTransport } from '../network/transport'

export interface EngineNetworkDriver {
  endpoints: readonly NetworkEndpoint[]
  transport: () => Promise<NetworkTransport>
}

function endpoint(host: string, purpose: string, required = true): NetworkEndpoint {
  return { url: `https://${host}/`, purpose, required }
}
const npm = endpoint('registry.npmjs.org', 'CLI package updates', false)

export const claudeNetwork: EngineNetworkDriver = {
  endpoints: [
    endpoint('api.anthropic.com', 'Model API, usage limits and account flags'),
    endpoint('claude.ai', 'Account sign-in'),
    endpoint('platform.claude.com', 'Token exchange and refresh'),
    endpoint('claude.com', 'Browser sign-in redirects', false),
    endpoint('sso.claude.com', 'Organization SSO, when used', false),
    endpoint('hcaptcha.com', 'Browser sign-in challenge, when requested', false),
    endpoint('downloads.claude.ai', 'Native CLI updates', false),
    npm,
    endpoint('http-intake.logs.us5.datadoghq.com', 'Telemetry; disabled by Bridge', false),
    endpoint('browser-intake-us5-datadoghq.com', 'Error reports; disabled by Bridge', false),
  ],
  transport: async () => (await import('../network/transport')).claudeTransport(),
}
export const codexNetwork: EngineNetworkDriver = {
  endpoints: [
    endpoint('auth.openai.com', 'Device sign-in and token refresh'),
    endpoint('chatgpt.com', 'Subscription model API and account limits'),
    endpoint('api.openai.com', 'API-key model API'),
    npm,
  ],
  transport: async () => (await import('../network/transport')).codexTransport(),
}
export const antigravityNetwork: EngineNetworkDriver = {
  endpoints: [
    endpoint('accounts.google.com', 'Google account sign-in'),
    endpoint('oauth2.googleapis.com', 'Token exchange and refresh'),
    endpoint('www.googleapis.com', 'Account and token information'),
    endpoint('daily-cloudcode-pa.googleapis.com', 'Personal account models and limits'),
    endpoint('cloudcode-pa.googleapis.com', 'Cloud account discovery and model API'),
    endpoint('aicode.googleapis.com', 'Model API, according to account mode'),
    endpoint('businessaicode.googleapis.com', 'Enterprise discovery and model API'),
    endpoint('businessaicode.us.rep.googleapis.com', 'Enterprise model API, US region'),
    endpoint('businessaicode.eu.rep.googleapis.com', 'Enterprise model API, EU region'),
    endpoint('aiplatform.googleapis.com', 'Vertex model API, when configured'),
    endpoint('aiplatform.us.rep.googleapis.com', 'Vertex model API, US region'),
    endpoint('aiplatform.eu.rep.googleapis.com', 'Vertex model API, EU region'),
    endpoint('discoveryengine.googleapis.com', 'Enterprise license discovery'),
    endpoint('us-discoveryengine.googleapis.com', 'Enterprise discovery, US region'),
    endpoint('eu-discoveryengine.googleapis.com', 'Enterprise discovery, EU region'),
    endpoint('play.googleapis.com', 'Telemetry', false),
    endpoint(
      'antigravity-cli-auto-updater-974169037036.us-central1.run.app',
      'CLI update check; disabled by Bridge',
      false,
    ),
    endpoint('storage.googleapis.com', 'CLI update downloads; automatic updates disabled', false),
  ],
  transport: async () => (await import('../network/transport')).antigravityTransport(),
}
export const bridgeEndpoints = [npm, endpoint('storage.googleapis.com', 'Image-time CLI installation', false)]
