// Official Windows archives. Check length before accepting each chunk and
// authenticate the complete archive against the pinned release metadata.
import { createHash } from 'node:crypto'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { githubReleaseBase } from '@kamin/bridge-contracts/download-mirror'

export const githubVersion = '2.4.1'
const releases = {
  arm64: {
    file: 'github-mcp-server_Windows_arm64.zip',
    size: 9057507,
    digest: '9f6a832917c337c781418643ff53ff4782dd2bc99e319c4d32c24d80f2cd5020',
  },
  ia32: {
    file: 'github-mcp-server_Windows_i386.zip',
    size: 9745060,
    digest: '82d78c248ad4480c833ee00309afc03e6e65414abc30bf3396eba457e4f50c6c',
  },
  x64: {
    file: 'github-mcp-server_Windows_x86_64.zip',
    size: 10046136,
    digest: 'afd67ae06e307298d63335ff9621d2294e50bcdd05acf96f2437686593c87c99',
  },
}

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

// The download runs on the client. Pass only proxy settings to a per-install
// agent. All other connector variables belong to the child process.
export function githubProxy(env?: Record<string, string>) {
  return {
    HTTPS_PROXY: env?.https_proxy ?? env?.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.HTTPS_PROXY,
    NO_PROXY: env?.no_proxy ?? env?.NO_PROXY ?? process.env.no_proxy ?? process.env.NO_PROXY,
  }
}

function downloadAgent(proxyEnv: ReturnType<typeof githubProxy>) {
  try {
    if (proxyEnv.HTTPS_PROXY) {
      if (!('setGlobalProxyFromEnv' in http)) throw new Error()
      const url = new URL(proxyEnv.HTTPS_PROXY)
      if (!['http:', 'https:'].includes(url.protocol) || url.pathname !== '/' || url.search || url.hash) throw new Error()
    }
    // The desktop ships Node 26. The project also typechecks with Node 22 declarations.
    const options = { keepAlive: false, proxyEnv }
    return new https.Agent(options)
  } catch {
    throw new DownloadError('GitHub MCP download failed. Check the HTTPS_PROXY URL and client proxy support.')
  }
}

function request(url: URL, agent: https.Agent, signal: AbortSignal) {
  return new Promise<IncomingMessage>((resolve, reject) => {
    https.get(url, { agent, signal, rejectUnauthorized: true, headers: { 'User-Agent': 'KaminIDE' } }, resolve).once('error', reject)
  })
}

function diagnostic(host: string, error: unknown, signal: AbortSignal) {
  // Never forward an exception message, a signed URL or proxy credentials.
  const code = (error as NodeJS.ErrnoException | null)?.code
  const allowed = /^(?:ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH|CERT_HAS_EXPIRED|ERR_TLS_CERT_ALTNAME_INVALID|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN)$/
  const reason = signal.aborted ? 'timed out' : code && allowed.test(code) ? code : 'network error'
  return new DownloadError(`GitHub MCP download failed at ${host} (${reason}). Check HTTPS access from this PC and the proxy settings.`)
}

export async function downloadGithubArchive(arch: keyof typeof releases, proxy = githubProxy(), mirror: string | null = null): Promise<Buffer> {
  try {
    return await fetchArchive(arch, proxy, githubReleaseBase(mirror))
  } catch (error) {
    const message = error instanceof DownloadError ? error.message : 'GitHub MCP download failed.'
    console.warn('[github-mcp]', message)
    throw new Error(message)
  }
}

class DownloadError extends Error {}

async function fetchArchive(arch: keyof typeof releases, proxy: ReturnType<typeof githubProxy>, mirror: string | null) {
  const asset = releases[arch]
  const agent = downloadAgent(proxy)
  const signal = AbortSignal.timeout(90_000)
  const path = 'github/github-mcp-server/releases/download/v' + githubVersion + '/' + asset.file
  let url = new URL(path, mirror ?? 'https://github.com/')
  try {
    for (let hop = 0; hop < 4; hop++) {
      const res = await request(url, agent, signal).catch(error => { throw diagnostic(url.hostname, error, signal) })
      try {
        const status = res.statusCode ?? 0
        if ([301, 302, 303, 307, 308].includes(status)) {
          if (mirror) throw new DownloadError('The GitHub release mirror must serve the archive without redirects.')
          const location = res.headers.location
          const next = location && URL.canParse(location, url.href) ? new URL(location, url) : null
          if (!next || next.protocol !== 'https:' || next.username || next.password || next.port ||
              !['github.com', 'release-assets.githubusercontent.com'].includes(next.hostname))
            throw new DownloadError(`GitHub MCP download failed at ${url.hostname} (unexpected redirect).`)
          url = next
          continue
        }
        if (status !== 200) {
          const hint = res.headers['x-squid-error'] ? ' Check the proxy access policy.' : ''
          throw new DownloadError(`GitHub MCP download failed at ${url.hostname} (HTTP ${status}).${hint}`)
        }
        const zip = Buffer.alloc(asset.size)
        let offset = 0
        let oversized = false
        try {
          for await (const chunk of res) {
            if (chunk.length > zip.length - offset) {
              oversized = true
              break
            }
            zip.set(chunk, offset)
            offset += chunk.length
          }
        } catch (error) { throw diagnostic(url.hostname, error, signal) }
        if (oversized || offset !== asset.size || sha256(zip) !== asset.digest) throw new DownloadError('GitHub MCP checksum mismatch')
        return zip
      } finally {
        res.destroy()
      }
    }
    throw new DownloadError('GitHub MCP download failed (too many redirects).')
  } finally {
    agent.destroy()
  }
}
