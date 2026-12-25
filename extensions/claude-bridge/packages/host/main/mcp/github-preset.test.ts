import { EventEmitter } from 'node:events'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { downloadGithubArchive, githubProxy } from './transports/github-release'
import { deflateRawSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { githubExecutable, installGitHubMcp } from './github-preset'

function archive(name: string, bytes: Buffer) {
  const entry = Buffer.from(name)
  const data = deflateRawSync(bytes)
  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50)
  local.writeUInt16LE(entry.length, 26)
  const directory = Buffer.alloc(46)
  directory.writeUInt32LE(0x02014b50)
  directory.writeUInt16LE(8, 10)
  directory.writeUInt32LE(data.length, 20)
  directory.writeUInt32LE(bytes.length, 24)
  directory.writeUInt16LE(entry.length, 28)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(1, 10)
  end.writeUInt32LE(local.length + entry.length + data.length, 16)
  return Buffer.concat([local, entry, data, directory, entry, end])
}

it('extracts the expected binary and rejects missing or invalid executables', () => {
  const image = Buffer.from('MZfixture')
  const exe = 'github-mcp-server.exe'
  expect(githubExecutable(archive(exe, image))).toEqual(image)
  expect(() => githubExecutable(archive('other.exe', image))).toThrow()
  expect(() => githubExecutable(archive(exe, Buffer.from('invalid')))).toThrow()
  expect(() => githubExecutable(Buffer.alloc(0))).toThrow()
})

function response(statusCode: number, headers: Record<string, string> = {}, data = Buffer.alloc(0)) {
  return Object.assign(Readable.from([data]), { statusCode, headers }) as unknown as IncomingMessage
}

function mockServer(...queue: Array<IncomingMessage | Error>) {
  return vi.spyOn(https, 'get').mockImplementation(((_url: URL, _options: unknown, resolve: (res: IncomingMessage) => void) => {
    const req = new EventEmitter()
    const next = queue.shift()!
    queueMicrotask(() => next instanceof Error ? req.emit('error', next) : resolve(next))
    return req
  }) as unknown as typeof https.get)
}

it('shares concurrent downloads only on the same route and rejects untrusted data before writing', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const get = mockServer(
    response(200, {}, Buffer.alloc(10046136)),
    response(302, { location: 'https://release-assets.githubusercontent.com/archive?private=example' }),
    Object.assign(new Error('private URL'), { code: 'ETIMEDOUT' }),
    response(403, { 'x-squid-error': 'ERR_ACCESS_DENIED' }),
  )
  vi.stubGlobal('process', Object.create(process, {
    platform: { value: 'win32' }, arch: { value: 'x64' },
  }))
  try {
    const first = installGitHubMcp()
    expect(installGitHubMcp()).toBe(first)
    await expect(installGitHubMcp({}, 'https://mirror.example/')).rejects.toThrow('different proxy or mirror')
    await expect(installGitHubMcp({ HTTPS_PROXY: 'http://alt.invalid' })).rejects.toThrow('different proxy')
    await expect(first).rejects.toThrow('checksum mismatch')
    expect(get).toHaveBeenCalledTimes(1)
    await expect(installGitHubMcp()).rejects.toThrow(/^GitHub MCP download failed at release-assets\.githubusercontent\.com \(ETIMEDOUT\)\. Check HTTPS access from this PC and the proxy settings\.$/)
    await expect(installGitHubMcp()).rejects.toThrow(/github\.com \(HTTP 403\).*proxy access policy/)
    expect(get).toHaveBeenCalledTimes(4)
    expect(JSON.stringify(warn.mock.calls)).toContain('HTTP 403')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('private')
  } finally {
    warn.mockRestore()
    get.mockRestore()
    vi.unstubAllGlobals()
  }
})

it.each(['http://github.com/file', 'https://other.invalid/file', 'https://github.com:8080/file', 'https://name@github.com/file'])(
  'rejects an unexpected archive redirect without following it (%s)', async location => {
    const get = mockServer(response(302, { location }))
    try {
      await expect(downloadGithubArchive('x64')).rejects.toThrow('unexpected redirect')
      expect(get).toHaveBeenCalledTimes(1)
    } finally { get.mockRestore() }
  },
)

it('checks mirrored bytes against the same release and never follows a redirect or falls back', async () => {
  const base = 'https://mirror.example:8443/downloads'
  const get = mockServer(
    response(200, {}, Buffer.alloc(10046136)),
    response(302, { location: 'https://github.com/archive' }),
    response(404),
  )
  try {
    const download = () => downloadGithubArchive('x64', githubProxy({ HTTPS_PROXY: '' }), base)
    await expect(download()).rejects.toThrow('checksum mismatch')
    await expect(download()).rejects.toThrow('without redirects')
    await expect(download()).rejects.toThrow('HTTP 404')
    expect(get).toHaveBeenCalledTimes(3)
    for (const [url, options] of get.mock.calls) {
      expect(String(url)).toBe(base + '/github/github-mcp-server/releases/download/v2.4.1/github-mcp-server_Windows_x86_64.zip')
      expect(options).toMatchObject({ rejectUnauthorized: true })
      expect((options as https.RequestOptions).headers).toEqual({ 'User-Agent': 'KaminIDE' })
    }
  } finally { get.mockRestore() }
})

it('passes only proxy settings and fails closed on an invalid proxy', async () => {
  const proxy = githubProxy({ HTTPS_PROXY: 'invalid', NO_PROXY: 'localhost', EXTRA: 'ignored' })
  expect(proxy).toEqual({ HTTPS_PROXY: 'invalid', NO_PROXY: 'localhost' })
  await expect(downloadGithubArchive('x64', proxy)).rejects.toThrow('HTTPS_PROXY')
})

it('uses the selected proxy for the actual tunnel without altering the global agent', async () => {
  const server = http.createServer()
  const targets: string[] = []
  server.on('connect', (req, socket) => {
    targets.push(req.url!)
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  const original = https.globalAgent
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('No port')
    const proxy = githubProxy({ HTTPS_PROXY: `http://127.0.0.1:${address.port}`, NO_PROXY: '' })
    await expect(downloadGithubArchive('x64', proxy)).rejects.toThrow('github.com')
    expect(targets).toEqual(['github.com:443'])
    expect(https.globalAgent).toBe(original)
  } finally {
    server.close()
  }
})
