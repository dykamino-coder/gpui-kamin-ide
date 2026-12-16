/** The session socket URL of a Bridge server given as an origin (http, https,
 *  ws or wss) or as the /ws/session URL itself.
 *
 *  The `/ws/session` suffix is idempotent: stored settings can already include
 *  it, and appending a second copy made the socket hang in "Connecting".
 *  `localhost` becomes `127.0.0.1`: on Windows `localhost` resolves to IPv6
 *  `::1` first while WSL/Podman port relays listen on IPv4 only, so every
 *  connect wasted a dead attempt before falling back. */
export function sessionEndpoint(serverUrl: string): string {
  const base = serverUrl
    .replace(/^http/, 'ws')
    .replace(/\/+$/, '')
    .replace(/\/ws\/session$/, '')
    .replace(/\/\/localhost(?=[:/]|$)/i, '//127.0.0.1')
  return `${base}/ws/session`
}
