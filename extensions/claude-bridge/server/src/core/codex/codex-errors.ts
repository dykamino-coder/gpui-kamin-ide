// ============================================================================
// Plain-language codex failures for the chat and the dashboard.
//
// codex reports transport failures as free text (reqwest/rustls messages,
// HTTP status lines). The common deployment problems behind a corporate proxy
// each have one fix on the Bridge side, so the user-facing text names it.
// ============================================================================

import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { RetireReason } from './codex-host-contracts'

export type CodexErrorKind =
  'login-required' | 'unauthorized' | 'proxy-auth' | 'proxy-denied' | 'region-blocked' | 'tls' | 'network' | 'other'

export interface CodexErrorInfo {
  kind: CodexErrorKind
  /** One-line explanation with the fix, shown in chat / dashboard. */
  message: string
  /** The original text, kept for the log and the details view. */
  detail: string
}

const HINTS: Record<Exclude<CodexErrorKind, 'other'>, string> = {
  'login-required':
    'ChatGPT is not signed in on this Bridge server. An administrator can sign in from the dashboard (ChatGPT card).',
  unauthorized:
    'ChatGPT rejected the Bridge sign-in (expired or revoked). An administrator must sign in again from the dashboard.',
  'proxy-auth':
    'The corporate proxy requires authentication (HTTP 407). Put the credentials into the proxy URL in Bridge network settings.',
  'proxy-denied':
    'The proxy refuses OpenAI (the answer came from the proxy). Add auth.openai.com, chatgpt.com and api.openai.com to its allowed domains.',
  'region-blocked':
    "OpenAI does not accept this network's exit address (unsupported_country_region_territory). Route Bridge through a network that exits in a supported region.",
  tls: 'TLS verification failed. Upload the corporate CA certificate in the dashboard config under Network / Proxy; codex receives it as CODEX_CA_CERTIFICATE.',
  network: 'Bridge cannot reach the OpenAI API. Check the proxy settings and network access of the Bridge server.',
}

// 'proxy-denied' has no text of its own (codex prints a bare 403); only the probe names it.
const PATTERNS: Array<[Exclude<CodexErrorKind, 'other' | 'login-required' | 'proxy-denied'>, RegExp]> = [
  ['region-blocked', /unsupported_country_region_territory|unsupported_country/i],
  ['proxy-auth', /\b407\b|proxy authentication required/i],
  [
    'tls',
    /certificate|self[- ]signed|unknown ?issuer|unable to get local issuer|invalid peer cert|handshake failure|\btls\b|\bssl\b/i,
  ],
  ['unauthorized', /\b401\b|unauthori[sz]ed|token (?:is )?(?:expired|invalid|revoked)|refresh[_ ]token|re-?login/i],
  [
    'network',
    /ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|connection (?:refused|reset)|dns error|timed? ?out|stream disconnected|error sending request/i,
  ],
]

/** codex keeps one writer per thread across processes (0.170.0
 *  rollout/src/writer_lock.rs): a thread open in the Codex terminal is refused
 *  to the app-server with "thread <id> already has an active writer". */
export function isThreadWriterBusy(text: string): boolean {
  return /already has an active writer/i.test(text)
}

/** codex 0.170.0 answers thread/resume of a thread it has no rollout for with
 *  "no rollout found for thread id <id>" (app-server thread_processor.rs,
 *  thread_store_resume_read_error); only that means the thread is gone. */
export function isThreadNotFound(text: string): boolean {
  return /no rollout found for (?:thread|conversation) id/i.test(text)
}

/** A chat still on the app-server of a sign-in the Codex terminal replaced. */
export const ACCOUNT_CHANGED =
  "The server's ChatGPT sign-in was changed in the Codex terminal. Send the message again: the chat continues on the new account."

/** A chat still on the app-server of a sign-in the Codex terminal removed. */
export const ACCOUNT_SIGNED_OUT =
  "The server's ChatGPT sign-in was removed in the Codex terminal (logout). Sign in again on the Codex account card, then send the message again."

export const THREAD_WRITER_BUSY =
  'This ChatGPT conversation is open in another Codex process, such as the Codex terminal. Exit it there, then open the chat again.'

export function classifyCodexError(text: string): CodexErrorInfo {
  const detail = text.trim()
  if (isThreadWriterBusy(detail)) return { kind: 'other', message: THREAD_WRITER_BUSY, detail }
  for (const [kind, re] of PATTERNS) if (re.test(detail)) return { kind, message: HINTS[kind], detail }
  return { kind: 'other', message: detail || 'codex failed', detail }
}

export function loginRequired(): CodexErrorInfo {
  return { kind: 'login-required', message: HINTS['login-required'], detail: 'account/read: no account' }
}

/** A codex error of a chat whose app-server the Codex terminal replaced
 *  (`retired`): a sign-in failure there is that replacement, not an expired
 *  sign-in, and says whether an account is left to continue on. */
export function describeCodexErrorOnHost(text: string, retired: RetireReason | undefined): string {
  const info = classifyCodexError(text)
  if (
    (retired !== 'account-changed' && retired !== 'signed-out') ||
    (info.kind !== 'unauthorized' && info.kind !== 'login-required')
  )
    return describeCodexError(info)
  return `${retired === 'signed-out' ? ACCOUNT_SIGNED_OUT : ACCOUNT_CHANGED} (${info.detail})`
}

/** `hint (detail)` unless the hint already is the detail. */
export function describeCodexError(info: CodexErrorInfo): string {
  return info.kind === 'other' || info.message === info.detail ? info.message : `${info.message} (${info.detail})`
}

/** The event with its transport failure (TLS, 407, unauthorized) in plain language. */
export function explainCodexEvent(event: AgentEvent, retired: RetireReason | undefined): AgentEvent {
  if (event.kind === 'stream.gap') {
    return {
      kind: 'notice',
      threadId: event.threadId,
      at: event.at,
      level: 'warning',
      message: `Engine event history is incomplete (${event.droppedEvents} early events omitted). Reread the engine's authoritative history before relying on this transcript.`,
    }
  }
  if (event.kind === 'turn.completed' && event.status === 'failed' && event.error) {
    return { ...event, error: { ...event.error, message: describeCodexErrorOnHost(event.error.message, retired) } }
  }
  if (event.kind === 'notice' && event.level === 'error') {
    return { ...event, message: describeCodexErrorOnHost(event.message, retired) }
  }
  return event
}
