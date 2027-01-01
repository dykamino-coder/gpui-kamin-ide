// Only these client-owned labels may cross the WebSocket error boundary.
// Error messages can include URLs, proxy credentials or certificate details.
const labels = {
  refused: 'Connection refused. Check the Bridge address and port.',
  reset: 'The connection to Bridge was reset.',
  timeout: 'Bridge did not respond in time.',
  dns: 'The Bridge hostname could not be resolved.',
  unreachable: 'The Bridge network is unreachable.',
  denied: 'The connection to Bridge was denied.',
  tls: 'The secure connection to Bridge failed. Check the certificate.',
  upgrade: 'The endpoint did not accept a WebSocket connection.',
  address: 'Check the Bridge server URL.',
  network: 'The connection to Bridge failed.',
} as const

export type TransportFailure = keyof typeof labels
const brief: Record<TransportFailure, string> = {
  refused: 'Refused', reset: 'Dropped', timeout: 'Timed out', dns: 'DNS error',
  unreachable: 'Unreachable', denied: 'Denied', tls: 'TLS error', upgrade: 'WS error',
  address: 'Bad URL', network: 'Offline',
}

export function shortFailureLabel(code: TransportFailure): string {
  return brief[knownFailure(code) ?? 'network']
}

export function knownFailure(value: unknown): TransportFailure | undefined {
  return typeof value === 'string' && Object.hasOwn(labels, value) ? value as TransportFailure : undefined
}
export function failureLabel(code: TransportFailure): string {
  return labels[knownFailure(code) ?? 'network']
}

/** The failure of a socket error, from its Node error code or `ws` message. */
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

/** The connection status a socket error leaves. */
export function socketError(err: unknown) {
  const transportFailureCode = transportFailure(err)
  return { status: 'error' as const, transportFailure: transportFailureCode, error: failureLabel(transportFailureCode) }
}