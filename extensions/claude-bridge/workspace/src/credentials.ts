// Service-owned secrets live only in the workspace HOME volume, never config/UI.
import { BridgeHttp, HttpError } from '@kamin/bridge-client/http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { StartupError } from './startup-error.js'

export const CREDENTIAL_FILE = 'workspace-credentials.json'
export const SESSION_FILE = 'workspace-browser-sessions.json'
export interface Credentials { version: 1; server: string; token: string; browserSecret: string }

export function privateWrite(file: string, value: unknown): void {
  const temporary = `${file}.${randomUUID()}.tmp`
  const fd = fs.openSync(temporary, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL, 0o600)
  try {
    try {
      fs.writeFileSync(fd, JSON.stringify(value))
      fs.fsyncSync(fd)
    } finally { fs.closeSync(fd) }
    fs.renameSync(temporary, file)
  } finally {
    try { fs.unlinkSync(temporary) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}

export function privateRead(file: string): unknown {
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0))
  try {
    const stat = fs.fstatSync(fd)
    if (!stat.isFile() || stat.size > 128 * 1024) throw new Error('Invalid private state')
    fs.fchmodSync(fd, 0o600)
    return JSON.parse(fs.readFileSync(fd, 'utf8'))
  } finally { fs.closeSync(fd) }
}

// Windows pipes can leave a trailing CR after the container reads one line.
// HTTP trims header whitespace, so the sync key and WebSocket must use the same token.
function bridgeToken(raw: string): string {
  const token = raw.trim()
  if (!token || token.length > 4096 || /[\r\n]/.test(token)) throw new StartupError('Invalid Bridge token')
  return token
}

export async function loadCredentials(storage: string, serverUrl: string, env = process.env): Promise<Credentials> {
  fs.mkdirSync(storage, { recursive: true, mode: 0o700 })
  fs.chmodSync(storage, 0o700)
  const base = new URL(serverUrl)
  if (!['http:', 'https:', 'ws:', 'wss:'].includes(base.protocol)) throw new StartupError('BRIDGE_SERVER_URL has to start with http, https, ws or wss')
  if (base.username || base.password || base.search || base.hash) {
    throw new StartupError('BRIDGE_SERVER_URL has to be the address alone, without a name, a password, ? or #')
  }
  base.protocol = ['https:', 'wss:'].includes(base.protocol) ? 'https:' : 'http:'
  const server = base.origin
  const file = path.join(storage, CREDENTIAL_FILE)
  if (fs.existsSync(file)) {
    const saved = privateRead(file) as Credentials
    if (saved.version !== 1 || saved.server !== server || typeof saved.token !== 'string' || !saved.token.trim() ||
      saved.token.length > 4096 || !/^[A-Za-z0-9_-]{43}$/.test(saved.browserSecret)) throw new StartupError('Invalid credentials or changed server; start once with --reset-credentials')
    const token = bridgeToken(saved.token)
    if (token !== saved.token) {
      saved.token = token
      privateWrite(file, saved)
    }
    return saved
  }
  if (env.BRIDGE_TOKEN && env.BRIDGE_TOKEN_FILE) throw new StartupError('Ambiguous token source: set BRIDGE_TOKEN or BRIDGE_TOKEN_FILE, not both')
  let token = env.BRIDGE_TOKEN ?? (env.BRIDGE_TOKEN_FILE ? fs.readFileSync(env.BRIDGE_TOKEN_FILE, 'utf8') : undefined)
  if (token === undefined) {
    // Existing first-run registration API. An administrative server may refuse;
    // then import a provided secret once rather than inventing a local token.
    const http = new BridgeHttp(server, undefined, { pinned: true, timeoutMs: 10_000 })
    try {
      token = (await http.createToken(`workspace-${randomUUID()}`)).token
    } catch (error) {
      if (!(error instanceof HttpError)) throw error
      if (error.status === 404) throw new StartupError('there is no KBridge server at BRIDGE_SERVER_URL')
      if (error.reason === 'status') throw new StartupError('Server registration refused; provide a bootstrap secret in BRIDGE_TOKEN_FILE')
      if (error.reason === 'invalid-answer') throw new StartupError('Invalid registration response')
      throw error
    }
  }
  const credentials: Credentials = { version: 1, server, token: bridgeToken(token), browserSecret: randomBytes(32).toString('base64url') }
  privateWrite(file, credentials)
  return credentials
}

export function resetCredentials(storage: string): void {
  for (const name of [CREDENTIAL_FILE, SESSION_FILE]) {
    try { fs.unlinkSync(path.join(storage, name)) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}
