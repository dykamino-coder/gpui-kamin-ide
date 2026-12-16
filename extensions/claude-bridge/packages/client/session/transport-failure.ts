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
  refused: 'Refused', reset: 'Reset', timeout: 'Timed out', dns: 'DNS error',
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
