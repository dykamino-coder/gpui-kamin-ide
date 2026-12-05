import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { parse } from 'yaml'
import { userConfigSnapshot } from './user-config-snapshot'
import type { PtySession } from './types'

export const COMPONENT_URI = 'bridge-component://'
export interface Component {
  name: string
  source: string
  kind: 'commands' | 'skills'
  description: string
  body: string
  file_path: string
  resources: Array<{ name: string; file_path: string }>
  unsupported?: string
  disabled: boolean
  userInvocable: boolean
}
export interface ComponentSnapshot {
  components: Component[]
  files: Map<string, string>
  sourcePaths: Map<string, string>
}
const UNSUPPORTED = [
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
const MAX_BYTES = 8 * 1024 * 1024
const MAX_FILES = 2048
const MAX_FILE = 1024 * 1024
const snapshots = new WeakMap<PtySession, ComponentSnapshot[]>()

/** Only synchronized, authenticated roots; never discover the server user's home. */
export function captureComponents(session: PtySession): ComponentSnapshot {
  if (!session.bearerHash) throw new Error('User components require an authenticated session')
  const roots = userConfigSnapshot(session.bearerHash, session.cwd)
  const result: ComponentSnapshot = { components: [], files: new Map(), sourcePaths: new Map() }
  const sources = [
    ...(roots.project ? [{ root: roots.project, source: 'project', namespace: '' }] : []),
    { root: roots.user, source: 'user', namespace: '' },
  ]
  let bytes = 0
  let count = 0
  function walk(root: string, directory = root): string[] {
    if (!fs.existsSync(directory)) return []
    const stat = fs.lstatSync(directory)
    if (stat.isSymbolicLink()) throw new Error('Symbolic links are not supported in user components')
    if (!stat.isDirectory()) return []
    const realRoot = fs.realpathSync(root)
    const files: string[] = []
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      if (++count > MAX_FILES) throw new Error('User component file limit exceeded')
      const file = path.join(directory, item.name)
      if (item.isSymbolicLink()) throw new Error('Symbolic links are not supported in user components')
      const relative = path.relative(realRoot, fs.realpathSync(file))
      if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('User component escapes its root')
      if (item.isDirectory()) files.push(...walk(root, file))
      else if (item.isFile()) files.push(file)
    }
    return files
  }
  function read(file: string): string {
    const size = fs.statSync(file).size
    bytes += size
    if (size > MAX_FILE || bytes > MAX_BYTES) throw new Error('User component byte limit exceeded')
    const buffer = fs.readFileSync(file)
    if (buffer.length !== size) throw new Error('User component changed while being captured; retry discovery')
    if (buffer.includes(0)) throw new Error('Binary user component resources are not supported')
    return buffer.toString('utf8')
  }
  // Enabled plugins have already been materialized by authenticated sync.
  const namespaces = new Set<string>()
  for (const file of walk(roots.pluginRoot).filter(
    (file) => path.basename(file) === 'plugin.json' && path.basename(path.dirname(file)) === '.claude-plugin',
  )) {
    const manifest = JSON.parse(read(file))
    if (typeof manifest.name !== 'string' || !/^[\w-]+$/.test(manifest.name) || namespaces.has(manifest.name))
      throw new Error('Invalid or ambiguous plugin namespace')
    namespaces.add(manifest.name)
    sources.push({ root: path.dirname(path.dirname(file)), source: 'plugin', namespace: `${manifest.name}:` })
  }
  const claimed = new Set<string>()
  const named = new Set<string>()
  for (const source of sources) {
    const provenanceFile = path.join(source.root, '.bridge-component-sources.json')
    const provenance: Record<string, string> = fs.existsSync(provenanceFile)
      ? JSON.parse(fs.readFileSync(provenanceFile, 'utf8'))
      : {}
    for (const kind of ['commands', 'skills'] as const) {
      const root = path.join(source.root, kind)
      const files = walk(root)
      const candidates = files.filter((file) =>
        kind === 'commands'
          ? file.endsWith('.md')
          : path.basename(file) === 'SKILL.md' || (path.dirname(file) === root && file.endsWith('.md')),
      )
      for (const file of candidates) {
        const relative = path.relative(root, file).split(path.sep).join('/')
        const directory = kind === 'skills' && path.basename(file) === 'SKILL.md'
        const defaultName = directory ? path.posix.dirname(relative) : relative.replace(/\.md$/, '')
        const key = `${source.namespace}${kind}/${defaultName}`
        if (claimed.has(key)) continue
        claimed.add(key) // A project opt-out shadows its user fallback as well.
        const raw = read(file)
        const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw)
        const metadata = front ? parse(front[1]!) : {}
        if (metadata && (typeof metadata !== 'object' || Array.isArray(metadata)))
          throw new Error('Invalid component metadata')
        const body = front ? raw.slice(front[0].length) : raw
        const name =
          source.namespace + (kind === 'skills' && typeof metadata?.name === 'string' ? metadata.name : defaultName)
        const identity = `${kind}/${name}`
        if (named.has(identity)) throw new Error(`Ambiguous component name: ${name}`)
        named.add(identity)
        const unsupported = UNSUPPORTED.filter((key) => metadata?.[key] !== undefined)
        if (/!`|```!/.test(body)) unsupported.push('executable substitution')
        const prefix = `${COMPONENT_URI}${randomUUID()}/`
        const resourceFiles = directory
          ? files.filter((other) => other.startsWith(path.dirname(file) + path.sep))
          : [file]
        const resources = resourceFiles.map((other) => {
          const name = path.relative(path.dirname(file), other).split(path.sep).join('/')
          const file_path = prefix + name.split('/').map(encodeURIComponent).join('/')
          result.files.set(file_path, other === file ? body : read(other))
          const originalPath = provenance[path.relative(source.root, other).split(path.sep).join('/')]
          if (typeof originalPath === 'string') result.sourcePaths.set(file_path, originalPath)
          return { name, file_path }
        })
        const file_path = resources.find((resource) => resource.name === path.basename(file))!.file_path
        result.components.push({
          name,
          kind,
          source: source.source,
          description: String(metadata?.description ?? ''),
          body,
          file_path,
          resources,
          disabled: metadata?.['disable-model-invocation'] === true,
          userInvocable: metadata?.['user-invocable'] !== false,
          ...(unsupported.length ? { unsupported: unsupported.join(', ') } : {}),
        })
      }
    }
  }
  const retained = snapshots.get(session) ?? []
  retained.push(result)
  snapshots.set(session, retained.slice(-4))
  return result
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
