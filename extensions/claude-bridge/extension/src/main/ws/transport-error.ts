import { failureLabel, type TransportFailure } from '../../../../webview/shared/transport-failure'

export function transportFailure(err: unknown): TransportFailure {
  const { code, message } = (err ?? {}) as { code?: unknown; message?: unknown }
  switch (code) {
    case 'ECONNREFUSED': return 'refused'
    case 'ECONNRESET': case 'EPIPE': return 'reset'
    case 'EAI_AGAIN': case 'ENOTFOUND': return 'dns'
    case 'EHOSTUNREACH': case 'ENETUNREACH': return 'unreachable'
    case 'ETIMEDOUT': return 'timeout'
    case 'EACCES': case 'EPERM': return 'denied'
    case 'ERR_INVALID_URL': return 'address'
  }
  if (typeof code === 'string' && /^(ERR_TLS_|ERR_SSL_|CERT_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_VERIFY_|UNABLE_TO_GET_ISSUER_)/.test(code)) return 'tls'
  if (typeof message === 'string') {
    if (message === 'Opening handshake has timed out') return 'timeout'
    if (/^Unexpected server response: (401|403)$/.test(message)) return 'denied'
    if (message.startsWith('Unexpected server response:')) return 'upgrade'
    if (message.startsWith('Invalid URL:') || message.startsWith("The URL's protocol")) return 'address'
  }
  return 'network'
}

export function socketError(err: unknown) {
  const transportFailureCode = transportFailure(err)
  return { status: 'error' as const, transportFailure: transportFailureCode, error: failureLabel(transportFailureCode) }
}
