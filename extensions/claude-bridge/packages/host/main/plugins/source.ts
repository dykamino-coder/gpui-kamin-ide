// Where a marketplace plugin's files come from. Every kind the catalogue format
// has is named here: files inside the marketplace, a Git repository or one
// folder of it. A kind Bridge cannot fetch is an error, never another folder.
import path from 'path'
import fs from 'fs'
import { publishCheckout } from '../marketplace/checkout'
import { bridgeHome } from '../bridge-home'
import { knownMarketplaces } from '../marketplace/known-store'
import { redactUrl, redactUrlsInText, sourceUrl } from '../marketplace/url-auth'
import { assertValidGitUrl } from '../validators'
import { trustedFolder } from '../catalog-icons/local'
import { fromCatalog, importedFolder } from './imported-folder'
import { runGit } from '../lib/git-async'
import { errorText } from '@kamin/bridge-contracts/error-text'

/** Result of `resolvePluginSource` — either a directory we can read from or
 *  a structured error so the UI can surface a redacted git failure on the
 *  plugin card without leaking credentials. */
export interface ResolveResult {
  dir: string | null
  folders?: string[]
  /** The commit the files are from (Git sources). */
  revision?: string
  error?: string
  /** Remote URL (redacted), so the user knows which repository failed. */
  url?: string
  ref?: string
}

export interface GitSource { kind: 'git'; url: string; ref?: string; sha?: string; subdir?: string }
export type PluginSource = { kind: 'local'; dir: string } | GitSource | { kind: 'unavailable'; error: string }

const FETCH_TIMEOUT_MS = 120_000
const text = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
/** A name, version or description as a page shows it: the files of others can hold anything there. */
export const shownText = (value: unknown): string => typeof value === 'string' ? value : typeof value === 'number' ? String(value) : ''
const validName = (name: unknown): name is string =>
  typeof name === 'string' && !!name && !/[\\/:]/.test(name) && !/^[. ]+$/.test(name)

/** `folder` inside `root`, or null when it leads outside. */
export function inside(root: string, folder: string): string | null {
  const dir = path.resolve(root, folder)
  const relative = path.relative(root, dir)
  return path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep) ? null : dir
}

export function artworkBase(source: PluginSource, market: string, dir: string) {
  return source.kind === 'git' && !inside(market, dir) ? bridgeHome().pluginSources : market
}

/** The plugins a marketplace file lists, the first of each name, with a bare
 *  folder name completed by `metadata.pluginRoot`. */
export function marketplaceEntries(file: any): any[] {
  const root = text(file?.metadata?.pluginRoot)
  const seen = new Set<string>()
  const entries: any[] = []
  for (const row of Array.isArray(file?.plugins) ? file.plugins : []) {
    if (typeof row?.name !== 'string' || seen.has(row.name)) continue
    seen.add(row.name)
    const bare = root && typeof row.source === 'string' && /^[^./\\][^/\\]*$/.test(row.source)
    entries.push(bare ? { ...row, source: './' + path.posix.join(root, row.source) } : row)
  }
  return entries
}

export function gitSource(src: any): PluginSource {
  const shorthand = src.source === 'github' ? text(src.repo) : text(src.url)
  const url = /^[\w.-]+\/[\w.-]+$/.test(shorthand) && src.source !== 'url' ? `https://github.com/${shorthand}.git` : shorthand
  if (!url || url.startsWith('-')) return { kind: 'unavailable', error: 'The marketplace names no repository for this plugin' }
  const revision = text(src.revision) || text(src.commit)
  let ref = text(src.ref) || revision
  let sha = text(src.sha)
  const commit = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i
  // The catalogue approved exactly this commit. An unreadable pin is refused:
  // the newest version is not what was approved.
  if (src.sha !== undefined && !commit.test(sha)) return { kind: 'unavailable', error: 'The marketplace pins this plugin to an invalid commit' }
  if (!sha && commit.test(ref)) { sha = ref; ref = '' }
  if (ref.startsWith('-')) return { kind: 'unavailable', error: 'Invalid plugin branch or tag' }
  const subdir = path.posix.normalize(text(src.path).replaceAll('\\', '/')).replace(/^\/+|\/+$/g, '') || '.'
  if (subdir.startsWith('-') || subdir.includes(':') || subdir.split('/').includes('..')) {
    return { kind: 'unavailable', error: 'Invalid plugin folder' }
  }
  if (src.source === 'git-subdir' && subdir === '.') return { kind: 'unavailable', error: 'The marketplace names no folder for this plugin' }
  return { kind: 'git', url, ...(ref ? { ref } : {}), ...(sha ? { sha: sha.toLowerCase() } : {}), ...(subdir === '.' ? {} : { subdir }) }
}

export function pluginSource(entry: any, baseDir: string): PluginSource {
  const src = entry?.source
  // A folder of the marketplace: "./folder" for Claude, { source: 'local', path } for Codex.
  const folder = typeof src === 'string' ? src : src?.source === 'local' ? text(src.path) : undefined
  if (folder !== undefined) {
    const dir = folder ? inside(baseDir, folder) : null
    return dir && fs.existsSync(dir) ? { kind: 'local', dir }
      : { kind: 'unavailable', error: `Source path "${folder}" not found inside marketplace` }
  }
  if (src === undefined) return { kind: 'local', dir: baseDir }
  if (!src || typeof src !== 'object') return { kind: 'unavailable', error: 'The marketplace gives this plugin no readable source' }
  if (src.source === 'directory' && typeof src.path === 'string') {
    const dir = path.resolve(baseDir, src.path)
    return fs.existsSync(dir) ? { kind: 'local', dir } : { kind: 'unavailable', error: `Directory ${src.path} does not exist` }
  }
  if (['url', 'git', 'github', 'git-subdir'].includes(src.source)) return gitSource(src)
  return { kind: 'unavailable', error: `Bridge cannot download plugins of the source type "${text(src.source) || 'unknown'}"` }
}

/** Never inside the marketplace: that can be a folder of Claude Code or of the person. */
const checkoutDir = (marketplace: string, name: string) => path.join(bridgeHome().pluginSources, marketplace, name)

/** Files the marketplace ships itself for a plugin it takes from a repository. */
function shippedDir(baseDir: string, name: string): string | null {
  const dir = path.join(baseDir, 'plugins', name)
  return fs.existsSync(dir) && !fs.existsSync(path.join(dir, '.git')) ? dir : null
}

/** The plugin's files if they are already on this machine. Never downloads. */
export function presentPluginDir(entry: any, marketplaceName: string, baseDir: string): string | null {
  const source = pluginSource(entry, baseDir)
  if (source.kind === 'local') return source.dir
  if (source.kind !== 'git' || !validName(entry.name)) return null
  const shipped = shippedDir(baseDir, entry.name)
  if (shipped) return shipped
  if (!validName(marketplaceName)) return null
  const dir = path.join(checkoutDir(marketplaceName, entry.name), source.subdir ?? '')
  return fs.existsSync(dir) ? dir : null
}

/** When a marketplace clone uses HTTP-Basic creds (oauth2 token in URL),
 *  the same creds usually authorize the plugin sub-repos on the same host —
 *  propagate the token so clones succeed without the user re-entering it. */
export function propagateMarketplaceAuth(pluginUrl: string, marketplaceName: string): string {
  try {
    const plug = new URL(pluginUrl)
    if (plug.protocol !== 'http:' && plug.protocol !== 'https:') return pluginUrl
    const mkt = new URL(sourceUrl(knownMarketplaces()[marketplaceName]?.source))
    if (mkt.host !== plug.host) return pluginUrl
    if (!mkt.username && !mkt.password) return pluginUrl
    if (plug.username || plug.password) return pluginUrl // don't clobber explicit creds
    plug.username = mkt.username
    plug.password = mkt.password
    return plug.toString()
  } catch { return pluginUrl }
}

export const head = async (dir: string): Promise<string> =>
  (await runGit(['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 10_000 })).stdout.trim()

/** Brings `dir` to the declared commit, or to the newest one of the declared
 *  branch. Only the plugin's own folder of a shared repository is downloaded. */
type CheckoutOptions = { config?: readonly string[]; onStderr?: (text: string) => void; files?: readonly string[] }
export async function checkOut(dir: string, source: GitSource, url: string, { config = [], onStderr, files }: CheckoutOptions = {}): Promise<void> {
  const git = (...args: string[]) => runGit([...config, ...args], { cwd: dir, timeoutMs: FETCH_TIMEOUT_MS, onStderr })
  if (fs.existsSync(path.join(dir, '.git'))) await git('remote', 'set-url', 'origin', url)
  else {
    await git('init', '--quiet')
    await git('config', 'core.longpaths', 'true') // Windows: the cache folder already takes half of 260 characters
    await git('remote', 'add', 'origin', url)
  }
  const partial = [...(source.subdir || files ? ['--filter=blob:none'] : []), ...(onStderr ? ['--progress'] : [])]
  if (files) await git('sparse-checkout', 'set', '--no-cone', ...files.map(file => '/' + file))
  else if (source.subdir) await git('sparse-checkout', 'set', '--cone', source.subdir)
  const branch = source.ref ?? 'HEAD'
  try {
    await git('fetch', '--depth=1', ...partial, 'origin', source.sha ?? branch)
  } catch (error) {
    // A server may refuse to hand out a commit by its id. Its branch has it.
    if (!source.sha) throw error
    await git('fetch', ...partial, 'origin', branch)
  }
  await git('checkout', '--quiet', '--detach', source.sha ?? 'FETCH_HEAD')
}

const running = new Map<string, Promise<string>>()

/** One download per folder at a time; a second caller gets the first's result. */
function checkedOut(dir: string, source: GitSource, url: string, files?: string[]): Promise<string> {
  const active = running.get(dir)
  if (active) return active
  const work = (async () => {
    if (!fs.existsSync(dir)) await publishCheckout(dir, temporary => checkOut(temporary, source, url, { files }))
    else if (!source.sha || await head(dir) !== source.sha) await checkOut(dir, source, url, { files })
    const revision = await head(dir)
    if (source.sha && revision !== source.sha) throw new Error('The downloaded commit is not the one the marketplace pins')
    return revision
  })().finally(() => running.delete(dir))
  running.set(dir, work)
  return work
}

/** The plugin's files, downloaded or brought up to date when they come from Git. */
export async function resolvePluginSource(entry: any, marketplaceName: string, baseDir: string): Promise<ResolveResult> {
  const market = knownMarketplaces()[marketplaceName]
  const imported = fromCatalog(entry, market)
  const missing = { dir: null, error: 'Reconnect to the original folder or repository to install this plugin.' }
  let source: PluginSource
  let folders: string[] | undefined
  if (imported) {
    let folder
    try {
      folder = await importedFolder(entry, market.catalogOrigin)
    } catch (error) {
      return { dir: null, error: error instanceof Error ? error.message : missing.error }
    }
    if (!folder) return missing
    if ('error' in folder && folder.error) missing.error = folder.error
    folders = folder.folders
    if (folder.local) return { dir: folder.local, folders }
    source = gitSource({ ...market.source, path: folder.relative })
    if (source.kind !== 'git') return missing
    try { assertValidGitUrl(source.url) } catch { return missing }
  } else source = pluginSource(entry, baseDir)
  if (source.kind === 'local') return { dir: source.dir }
  if (source.kind === 'unavailable') return { dir: null, error: source.error }
  if (!validName(entry.name) || !validName(marketplaceName)) return { dir: null, error: 'Invalid plugin name' }
  const checkout = market?.catalogOrigin || baseDir
  const shipped = !imported && shippedDir(checkout, entry.name)
  if (shipped && await trustedFolder(checkout, shipped)) return { dir: shipped }
  const root = checkoutDir(marketplaceName, entry.name)
  try {
    const revision = await checkedOut(root, source, propagateMarketplaceAuth(source.url, marketplaceName), folders)
    const dir = path.join(root, source.subdir ?? '')
    if (imported && !await trustedFolder(root, dir)) return missing
    if (!fs.existsSync(dir)) throw new Error(`The repository has no folder ${source.subdir}`)
    return { dir, revision, folders }
  } catch (err: any) {
    const stderrRaw = typeof err?.stderr === 'string' ? err.stderr : ''
    const error = redactUrlsInText(stderrRaw || errorText(err)).slice(0, 500)
    const url = redactUrl(source.url)
    console.error(`[plugins] download failed for ${entry.name} <${url}> ref=${source.sha ?? source.ref ?? 'HEAD'}:`, error)
    if (market?.catalogOrigin) return missing
    return { dir: null, error, url, ref: source.sha ?? source.ref }
  }
}
