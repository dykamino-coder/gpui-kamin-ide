import { lookup } from 'node:dns/promises'
import net from 'node:net'

// ── SSRF protection ─────────────────────────────────────────────────────────
// The URL is attacker-controlled (the remote CLI asks us to fetch it), so the
// block list must resist every bypass: DNS names that resolve to internal IPs,
// IPv6 (loopback / ULA / link-local / v4-mapped), non-dotted-quad literals
// (integer / hex), and 3xx redirects to any of the above. We therefore resolve
// the host to the IPs it would actually connect to and reject if ANY is
// private, and we re-run this check on every redirect hop.

function ipv4IsPrivate(ip: string): boolean {
  const o = ip.split('.').map(Number)
  if (o.length !== 4 || o.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true // malformed → block
  const [a, b] = o as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true                 // this-net / private / loopback
  if (a === 169 && b === 254) return true                           // link-local + AWS/GCP metadata
  if (a === 172 && b >= 16 && b <= 31) return true                  // 172.16.0.0/12
  if (a === 192 && b === 168) return true                           // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true                 // CGNAT 100.64.0.0/10
  if (a === 192 && b === 0 && o[2] === 0) return true               // 192.0.0.0/24
  if (a >= 224) return true                                         // multicast / reserved
  return false
}

function ipv6IsPrivate(ip: string): boolean {
  let s = ip.toLowerCase()
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1)
  const zone = s.indexOf('%'); if (zone >= 0) s = s.slice(0, zone) // strip fe80::1%eth0 zone id
  if (s === '::1' || s === '::') return true                        // loopback / unspecified
  // v4-mapped `::ffff:a.b.c.d`. The WHATWG URL parser normalises this to the HEX
  // hextet form (`::ffff:7f00:1`), so a dotted-decimal-only match was dead code
  // and `::ffff:127.0.0.1` / `::ffff:169.254.169.254` slipped straight through.
  const mapped = s.match(/^::ffff:(.+)$/)
  if (mapped) {
    const tail = mapped[1]!
    if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) return ipv4IsPrivate(tail)
    const g = tail.split(':')
    if (g.length === 2) {
      const hi = parseInt(g[0]!, 16), lo = parseInt(g[1]!, 16)
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return ipv4IsPrivate([(hi >> 8) & 255, hi & 255, (lo >> 8) & 255, lo & 255].join('.'))
      }
    }
    return true // unparseable v4-mapped → fail closed
  }
  const head = s.split(':')[0] || ''
  if (/^f[cd]/.test(head)) return true                             // ULA fc00::/7
  if (/^fe[89ab]/.test(head)) return true                          // link-local fe80::/10
  return false
}

/** Decode the non-dotted-quad IPv4 literals browsers/curl accept (decimal
 *  `2130706433`, hex `0x7f000001`) into a dotted quad, else null. */
function decodeIntHost(host: string): string | null {
  let n: number | null = null
  if (/^\d+$/.test(host)) n = Number(host)
  else if (/^0x[0-9a-f]+$/i.test(host)) n = parseInt(host, 16)
  if (n === null || !Number.isFinite(n) || n < 0 || n > 0xffffffff) return null
  return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
}

/** True if the host resolves to (or literally is) a private/internal address. */
async function resolvesToPrivate(hostname: string, signal: AbortSignal): Promise<boolean> {
  const host = hostname.replace(/^\[|\]$/g, '')
  const kind = net.isIP(host)
  if (kind === 4) return ipv4IsPrivate(host)
  if (kind === 6) return ipv6IsPrivate(host)
  const asInt = decodeIntHost(host)
  if (asInt) return ipv4IsPrivate(asInt)
  // OS lookup cannot be cancelled, but a stopped tool need not wait for it.
  // Propagate DNS errors instead of making fetch resolve the failed name again.
  let stop!: () => void
  const aborted = new Promise<never>((_, reject) => {
    stop = () => reject(signal.reason)
    signal.addEventListener('abort', stop, { once: true })
  })
  try {
    const addrs = await Promise.race([lookup(host, { all: true }), aborted])
    return !addrs.length || addrs.some(a => a.family === 4 ? ipv4IsPrivate(a.address) : ipv6IsPrivate(a.address))
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** Returns a human reason string if the URL must be blocked, else null. */
export async function blockReason(parsed: URL, signal: AbortSignal): Promise<string | null> {
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return 'non-HTTP protocol'
  const host = parsed.hostname.toLowerCase().replace(/\.$/, '') // strip FQDN trailing dot (`localhost.`)
  if (host === 'localhost' || host.endsWith('.localhost')) return 'localhost'
  if (await resolvesToPrivate(host, signal)) return 'private/internal address'
  return null
}

/** Heuristic: does this look like an internal host that may legitimately serve
 *  plain http (no public TLS)? Single-label hosts (http://wiki) or the common
 *  internal TLDs. Used to skip the https auto-upgrade when a TLS handshake
 *  would just fail. Private-IP literals are still hard-blocked by isBlockedUrl. */
export function isLikelyIntranetHost(hostname: string): boolean {
  if (!hostname.includes('.')) return true // single-label, e.g. http://wiki
  return /\.(local|internal|lan|corp|home|intranet)$/.test(hostname)
}
