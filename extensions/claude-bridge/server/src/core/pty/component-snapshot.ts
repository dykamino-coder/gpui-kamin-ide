import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parseUserFrontmatter } from '../user-frontmatter'
import { userConfigSnapshot } from './user-config-snapshot'
import type { PtySession } from '../types/pty'
import { logger } from '../logger'
import { argumentNames } from './component-arguments'
import {
  CATALOG_MAX_BYTES,
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  COMPONENT_MAX_FILE_BYTES,
  SYNC_MAX_NODES,
  isPublishableResource,
} from '../../shared/component-limits'

export const COMPONENT_URI = 'bridge-component://'
export interface Component {
  name: string
  source: string
  kind: 'commands' | 'skills'
  description: string
  body: string
  file_path: string
  resources: Array<{ name: string; file_path: string }>
  /** Settings this engine does not enforce; the component runs without them. */
  unsupported?: string
  disabled: boolean
  userInvocable: boolean
  /** Names of the positional arguments (`arguments` in the header): `$name` is the N-th one. */
  argumentNames: string[]
}
export interface ComponentSnapshot {
  components: Component[]
  files: Map<string, string>
  sourcePaths: Map<string, string>
  /** One line per skipped component or resource. */
  diagnostics: string[]
}
/** Settings a Bridge text engine cannot enforce: the component still runs, with one note. */
const IGNORED_SETTINGS = [
  'tools',
  'hooks',
  'allowed-tools',
  'disallowed-tools',
  'context',
  'agent',
  'paths',
  'shell',
  'model',
  'effort',
]
const snapshots = new WeakMap<PtySession, ComponentSnapshot[]>()
// Sync replaces these roots atomically. A publication identity, not a lookup count,
// invalidates the cache. Sessions retain issued immutable resources until disposal.
const published = new Map<string, ComponentSnapshot>()
const allocations: Array<{ reference: WeakRef<ComponentSnapshot>; bytes: number }> = []
const sizes = new WeakMap<ComponentSnapshot, number>()
function admit(snapshot: ComponentSnapshot, bytes: number) {
  let total = bytes
  for (let i = allocations.length - 1; i >= 0; i--) {
    if (!allocations[i]!.reference.deref()) allocations.splice(i, 1)
    else total += allocations[i]!.bytes
  }
  // Never evict an issued URI. Refuse a new publication if live sessions hold
  // the process budget; unchanged publications share the same immutable object.
  if (total > 12 * CATALOG_MAX_BYTES) throw new Error('Component resource budget exceeded; close inactive sessions')
  sizes.set(snapshot, bytes)
  allocations.push({ reference: new WeakRef(snapshot), bytes })
}
function publicationKey(roots: string[]): string {
  return JSON.stringify(
    roots.map((root) => {
      try {
        const stat = fs.lstatSync(root)
        return [root, stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs]
      } catch {
        return [root, null]
      }
    }),
  )
}
function retain(session: PtySession, snapshot: ComponentSnapshot): ComponentSnapshot {
  const retained = snapshots.get(session) ?? []
  if (!retained.includes(snapshot)) {
    const bytes = [...retained, snapshot].reduce((sum, entry) => sum + (sizes.get(entry) ?? 0), 0)
    if (bytes > 12 * CATALOG_MAX_BYTES)
      throw new Error('Session component resource budget exceeded; start a new session')
    retained.push(snapshot)
    snapshots.set(session, retained)
  }
  return snapshot
}

/** Only synchronized, authenticated roots; never discover the server user's home.
 *  Isolation is per component: a link, an escape, a limit or an unreadable file
 *  skips only that component (or resource) with one diagnostic, never the catalog. */
export function captureComponents(session: PtySession): ComponentSnapshot {
  if (!session.bearerHash) throw new Error('User components require an authenticated session')
  const roots = userConfigSnapshot(session.bearerHash, session.cwd)
  const version = publicationKey([roots.user, ...(roots.project ? [roots.project] : []), roots.pluginRoot])
  const cached = published.get(version)
  if (cached) return retain(session, cached)
  const result: ComponentSnapshot = { components: [], files: new Map(), sourcePaths: new Map(), diagnostics: [] }
  const skip = (what: string, reason: unknown) =>
    result.diagnostics.push(`${what}: ${reason instanceof Error ? reason.message : String(reason)}`)
  const sources = [
    ...(roots.project ? [{ root: roots.project, source: 'project', namespace: '' }] : []),
    { root: roots.user, source: 'user', namespace: '' },
  ]
  let bytes = 0
  function walk(root: string): string[] {
    if (!fs.existsSync(root)) return []
    const stat = fs.lstatSync(root)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return []
    const realRoot = fs.realpathSync(root)
    const files: string[] = []
    const visit = (directory: string) => {
      for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
        const file = path.join(directory, item.name)
        if (files.length >= SYNC_MAX_NODES) return skip(root, `more than ${SYNC_MAX_NODES} files`)
        if (item.isSymbolicLink()) {
          skip(file, 'symbolic links are not supported in user components')
          continue
        }
        const relative = path.relative(realRoot, fs.realpathSync(file))
        if (relative.startsWith('..') || path.isAbsolute(relative)) {
          skip(file, 'escapes its root')
          continue
        }
        if (item.isDirectory()) visit(file)
        else if (item.isFile()) files.push(file)
      }
    }
    try {
      visit(root)
    } catch (error) {
      skip(root, error)
    }
    return files
  }
  function read(file: string): string {
    const size = fs.statSync(file).size
    if (size > COMPONENT_MAX_FILE_BYTES) throw new Error(`larger than ${COMPONENT_MAX_FILE_BYTES} bytes`)
    const buffer = fs.readFileSync(file)
    if (buffer.length !== size) throw new Error('changed while being captured; retry discovery')
    if (buffer.includes(0)) throw new Error('binary content')
    return buffer.toString('utf8')
  }
  // Enabled plugins have already been materialized by authenticated sync.
  const namespaces = new Set<string>()
  const duplicateNamespaces = new Set<string>()
  for (const file of walk(roots.pluginRoot).filter(
    (file) => path.basename(file) === 'plugin.json' && path.basename(path.dirname(file)) === '.claude-plugin',
  )) {
    let manifest: Record<string, unknown>
    try {
      manifest = JSON.parse(read(file))
    } catch {
      continue
    }
    if (typeof manifest.name !== 'string' || !/^[\w-]+$/.test(manifest.name)) continue
    if (namespaces.has(manifest.name)) {
      duplicateNamespaces.add(`${manifest.name}:`)
      continue
    }
    namespaces.add(manifest.name)
    sources.push({ root: path.dirname(path.dirname(file)), source: 'plugin', namespace: `${manifest.name}:` })
  }
  const claimed = new Set<string>()
  const named = new Set<string>()
  const ambiguous = new Set<string>()
  for (const source of sources) {
    if (duplicateNamespaces.has(source.namespace)) continue
    let provenance: Record<string, string> = {}
    try {
      const provenanceFile = path.join(source.root, '.bridge-component-sources.json')
      if (fs.existsSync(provenanceFile)) provenance = JSON.parse(fs.readFileSync(provenanceFile, 'utf8'))
    } catch (error) {
      skip(`${source.source} component provenance`, error)
    }
    for (const kind of ['commands', 'skills'] as const) {
      const root = path.join(source.root, kind)
      const files = walk(root)
      const isSkill = (file: string) => path.basename(file).toLowerCase() === 'skill.md'
      // A SKILL.md inside another skill's folder is that skill's resource, not a skill.
      const skillDirs = files.filter(isSkill).map((file) => path.dirname(file))
      const nested = (file: string) =>
        skillDirs.some((dir) => dir !== path.dirname(file) && path.dirname(file).startsWith(dir + path.sep))
      const candidates = files.filter((file) =>
        kind === 'commands'
          ? file.endsWith('.md') && isPublishableResource(path.relative(root, file).split(path.sep).join('/'))
          : (isSkill(file) && !nested(file)) || (path.dirname(file) === root && file.endsWith('.md')),
      )
      for (const file of candidates) {
        const relative = path.relative(root, file).split(path.sep).join('/')
        const directory = kind === 'skills' && isSkill(file)
        // Like Claude and the menu, a skill is named by its own folder, at any depth.
        const defaultName = directory
          ? path.posix.basename(path.posix.dirname(relative))
          : relative.replace(/\.md$/, '')
        const key = `${source.namespace}${kind}/${defaultName}`
        if (claimed.has(key)) continue
        claimed.add(key) // A project opt-out shadows its user fallback as well.
        try {
          const component = capture(file, directory, defaultName)
          if (!component) continue
          if (named.has(`${kind}/${component.name}`)) {
            ambiguous.add(`${kind}/${component.name}`)
            continue
          }
          named.add(`${kind}/${component.name}`)
          result.components.push(component)
        } catch (error) {
          skip(`${source.source} ${kind.slice(0, -1)} ${source.namespace}${defaultName}`, error)
        }
      }
      function capture(file: string, directory: boolean, defaultName: string): Component | undefined {
        const raw = read(file).replace(/^\uFEFF/, '')
        const { meta, body } = parseUserFrontmatter(raw, file)
        const metadata = Object.fromEntries(
          Object.entries(meta).map(([key, value]) => [
            key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`),
            value === 'true' ? true : value === 'false' ? false : value,
          ]),
        )
        const name =
          source.namespace + (kind === 'skills' && typeof metadata?.name === 'string' ? metadata.name : defaultName)
        const ignored = IGNORED_SETTINGS.filter((key) => metadata?.[key] !== undefined)
        if (/!`|```!/.test(body)) ignored.push('executable substitution')
        const folder = path.dirname(file)
        const resourceFiles = directory
          ? files.filter(
              (other) =>
                other === file ||
                (other.startsWith(folder + path.sep) &&
                  isPublishableResource(path.relative(folder, other).split(path.sep).join('/'))),
            )
          : [file]
        if (resourceFiles.length > COMPONENT_MAX_ENTRIES) throw new Error(`more than ${COMPONENT_MAX_ENTRIES} files`)
        const texts = new Map<string, string>([[file, body]])
        let own = Buffer.byteLength(raw)
        for (const other of resourceFiles) {
          if (other === file) continue
          try {
            const text = read(other)
            texts.set(other, text)
            own += Buffer.byteLength(text)
          } catch (error) {
            skip(other, error) // The same files the client leaves on the machine.
          }
        }
        if (own > COMPONENT_MAX_BYTES) throw new Error(`more than ${COMPONENT_MAX_BYTES} bytes of text`)
        if (bytes + own > CATALOG_MAX_BYTES) throw new Error('catalog byte budget exhausted')
        bytes += own
        const prefix = `${COMPONENT_URI}${randomUUID()}/`
        const resources = [...texts].map(([other, text]) => {
          const name = path.relative(folder, other).split(path.sep).join('/')
          const file_path = prefix + name.split('/').map(encodeURIComponent).join('/')
          result.files.set(file_path, text)
          const originalPath = provenance[path.relative(source.root, other).split(path.sep).join('/')]
          if (typeof originalPath === 'string') result.sourcePaths.set(file_path, originalPath)
          return { name, file_path }
        })
        return {
          name,
          kind,
          source: source.source,
          description: String(metadata?.description ?? ''),
          body,
          file_path: resources[0]!.file_path,
          resources,
          disabled: metadata?.['disable-model-invocation'] === true,
          userInvocable: metadata?.['user-invocable'] !== false,
          argumentNames: argumentNames(metadata?.arguments),
          ...(ignored.length ? { unsupported: ignored.join(', ') } : {}),
        }
      }
    }
  }
  result.components = result.components.filter((component) => !ambiguous.has(`${component.kind}/${component.name}`))
  if (result.diagnostics.length) logger.warn('User components skipped', { diagnostics: result.diagnostics })
  admit(result, bytes)
  published.set(version, result)
  while (
    published.size > 32 ||
    [...published.values()].reduce((sum, entry) => sum + (sizes.get(entry) ?? 0), 0) > 2 * CATALOG_MAX_BYTES
  )
    published.delete(published.keys().next().value!)
  return retain(session, result)
}

export function componentText(session: PtySession, uri: string): string {
  if (!/^bridge-component:\/\/[\w-]+\/(?!.*(?:^|\/)\.\.?(?:\/|$))[^?#]+$/.test(uri))
    throw new Error('Invalid component URI')
  for (const snapshot of snapshots.get(session) ?? []) {
    const text = snapshot.files.get(uri)
    if (text !== undefined) return text
  }
  throw new Error('Unknown or expired component URI for this session; discover skills again')
}

/** Policy always sees the authenticated publisher's path, never a model-supplied footer. */
export function componentSourcePath(session: PtySession, uri: string): string {
  componentText(session, uri)
  for (const snapshot of snapshots.get(session) ?? []) {
    const original = snapshot.sourcePaths.get(uri)
    if (original) return original
  }
  throw new Error('Component has no authenticated source path; synchronize configuration again')
}
