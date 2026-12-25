// Codex discovers text skills on the same host and in the same project as its Read tool.
// Only catalog metadata crosses this call. Opening the instructions is a normal Read.
import fs from 'node:fs/promises'
import path from 'node:path'
import YAML from 'yaml'
import { userComponents } from '../../components/user-components'
import { PluginScan } from '../../plugins/scan'
import { textResult } from '../tool-result'
import { SkillMetadata, rememberLeaf } from './skill-metadata'
import { readTextCached, type CachedText } from '../../utils/file-read-cache'
import { componentContent, skipComponentDirectory } from '../../sync/component-resources'
import type { ToolCallContext } from '../executor'
import { extractFrontmatter, flagOf } from '../../frontmatter'
import { pluginSkillRefs, readEffectivePluginManifest } from '../../plugins/effective-manifest'
import { listEnabledInstalledPlugins } from '../../plugins/enabled'

interface Entry {
  name: string
  source: string
  description: string
  file_path: string
}

function contained(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

// Bound time spent walking a marketplace package that declares "." as its
// skills directory. Explicitly named roots still work inside a dependency.
const MAX_DEPTH = 16
const MAX_ENTRIES = 16_384
interface ScanBudget { remaining: number; incomplete: boolean }

async function skillFiles(root: string, refs: string[], recursive: boolean, metadata: SkillMetadata, budget: ScanBudget, context?: ToolCallContext): Promise<string[]> {
  context?.signal?.throwIfAborted()
  const realRoot = await fs.realpath(root).catch(() => null)
  if (!realRoot) return []
  const files = new Set<string>()
  const visited = new Set<string>()
  function takeEntry(): boolean {
    context?.signal?.throwIfAborted()
    if (budget.remaining <= 1) {
      budget.remaining = 0
      budget.incomplete = true
      return false
    }
    if (budget.remaining % 256 === 0) context?.onProgress?.()
    budget.remaining--
    return true
  }
  // `disk`: where a linked skill folder really is; its name stays the link's.
  async function visit(location: string, depth: number, disk = location): Promise<void> {
    if (visited.has(location) || budget.remaining <= 0) return
    if (depth > MAX_DEPTH) { budget.incomplete = true; return }
    context?.signal?.throwIfAborted()
    visited.add(location)
    let revision: string | undefined
    if (!recursive && depth === 1) {
      const stat = await metadata.stat(disk, true).catch(() => null)
      context?.signal?.throwIfAborted()
      if (!stat?.isDirectory()) return
      revision = [stat.dev, stat.ino, stat.size, stat.ctimeNs, stat.mtimeNs].join(':')
      if (metadata.hasSingleSkill(disk, revision)) {
        if (takeEntry()) files.add(path.join(location, 'SKILL.md'))
        return
      }
    }
    const dir = await fs.opendir(disk).catch(() => null)
    if (!dir) return
    // Project and user catalogs have only one level of child directories.
    // Batch those leaves only, so recursive plugin scans cannot multiply
    // concurrency or keep an unbounded number of directory handles open.
    const leaves: [name: string, disk: string][] = []
    async function flush() {
      await metadata.beginBatch()
      const results = await Promise.allSettled(leaves.splice(0).map(([child, disk]) => visit(child, 1, disk)))
      for (const result of results) if (result.status === 'rejected') throw result.reason
    }
    let count = 0
    let canonical = false
    for await (const entry of dir) {
      if (!takeEntry()) return
      count++
      canonical = entry.isFile() && entry.name === 'SKILL.md'
      const child = path.join(location, entry.name)
      if (entry.isFile() && entry.name.toLowerCase() === 'skill.md') files.add(child)
      // Skill installers link a folder into the user's or project's catalog.
      const target = entry.isDirectory() ? child
        : !recursive && depth === 0 && entry.isSymbolicLink() ? await fs.realpath(child).catch(() => null) : null
      if (target && (recursive || depth === 0) && !skipComponentDirectory(entry.name)) {
        if (recursive) await visit(child, depth + 1)
        else {
          leaves.push([child, target])
          if (leaves.length === 16) await flush()
        }
      }
    }
    if (revision && count === 1 && canonical) rememberLeaf(disk, revision)
    if (leaves.length) await flush()
  }
  for (const ref of refs) {
    context?.signal?.throwIfAborted()
    if (--budget.remaining <= 0) { budget.incomplete = true; break }
    const location = path.resolve(root, ref)
    if (!contained(root, location)) continue
    const real = await fs.realpath(location).catch(() => null)
    if (!real || !contained(realRoot, real)) continue
    const stat = await fs.lstat(location).catch(() => null)
    if (stat?.isFile() && path.basename(location).toLowerCase() === 'skill.md') files.add(location)
    if (stat?.isDirectory()) {
      if (!recursive) await metadata.enableLocal(location)
      await visit(location, 0)
    }
  }
  return [...files].sort()
}

// A new file revision or a Bridge write produces a new CachedText. Keep
// only the parsed summary for the lifetime of the existing text cache entry.
interface Summary { name: string; description?: string }
const summaries = new WeakMap<CachedText, Summary | null>()

async function describeSkill(file: string, source: string, metadata: SkillMetadata): Promise<{ name: string; row?: Entry } | null> {
  const stat = await metadata.stat(file, false)
  if (!stat.isFile() || stat.size > 100_000) return null
  const cached = await readTextCached(file, stat, metadata.readBytes)
  let summary = summaries.get(cached)
  if (summary === undefined) {
    summary = parseSummary(file, cached)
    summaries.set(cached, summary)
  }
  if (!summary) return null
  const { name, description } = summary
  return description === undefined ? { name } : { name, row: { name, source, description, file_path: file } }
}

function parseSummary(file: string, cached: CachedText): Summary | null {
  const text = componentContent(cached)?.replace(/^\uFEFF/, '')
  if (text === undefined) return null
  const front = extractFrontmatter(text)
  if (front === null && /^---/.test(text)) return null
  const meta = (front ? YAML.parse(front) : {}) ?? {}
  if (typeof meta !== 'object' || Array.isArray(meta)) return null
  // These entries depend on the native engine for scoping, permission
  // restrictions, interpolation or execution. Keep that contract with Claude.
  const name = typeof meta.name === 'string' && meta.name.trim() ? meta.name : path.basename(path.dirname(file))
  const requiresNativeRuntime = ['hooks', 'allowed-tools', 'disallowed-tools', 'context', 'agent', 'paths', 'shell', 'model', 'effort']
  if (requiresNativeRuntime.some(k => k in meta) || /!`|^\s*```!/m.test(text)) return { name }
  const disable = meta['disable-model-invocation'] ?? meta.disableModelInvocation
  if (disable !== undefined && flagOf(disable) !== false) return { name }
  const description = typeof meta.description === 'string' ? meta.description : name
  return { name, description: description.slice(0, 600) }
}

export async function listWorkspaceSkills(input: Record<string, unknown>, context?: ToolCallContext) {
  if (Object.keys(input).length) throw new Error('ListWorkspaceSkills takes no arguments')
  const signal = context?.signal
  signal?.throwIfAborted()
  if (context?.serverSkillCatalog) return { content: [] }
  const cwd = context?.cwd
  const skills = new Map<string, Entry>()
  const claimedDirectories = new Set<string>()
  const claimedNames = new Set<string>()
  const budget: ScanBudget = { remaining: MAX_ENTRIES, incomplete: false }
  async function add(root: string, refs: string[], source: string, recursive: boolean, on = (_file: string) => true): Promise<void> {
    const namespace = source.startsWith('plugin:') ? source + '/' : ''
    const metadata = new SkillMetadata()
    const files = (await skillFiles(root, refs, recursive, metadata, budget, context)).filter(on)
    // Read concurrently but apply opt-outs and overrides in sorted file order.
    const width = 16
    for (let i = 0; i < files.length; i += width) {
      await metadata.beginBatch()
      signal?.throwIfAborted()
      const entries = await Promise.all(files.slice(i, i + width).map(file => {
        const directory = namespace + path.basename(path.dirname(file))
        if (claimedDirectories.has(directory)) return null
        claimedDirectories.add(directory)
        return describeSkill(file, source, metadata).catch(() => null)
      }))
      signal?.throwIfAborted()
      for (const entry of entries) {
        if (!entry) continue
        const key = namespace + entry.name
        if (claimedNames.has(key)) continue
        claimedNames.add(key)
        if (entry.row) skills.set(key, entry.row)
      }
    }
  }
  // Inspect project overrides first. If a project scan was truncated it may
  // contain an opt-out, so omit the lower-priority user catalog for this call.
  if (cwd) await add(cwd, ['.claude/skills'], 'project', false)
  for (const { dir, state } of userComponents('skills')) {
    if (budget.incomplete) break
    await add(path.dirname(path.dirname(dir)), [path.join(path.basename(path.dirname(dir)), 'skills')], 'user', false, file => state(path.relative(dir, file)) === 'on')
  }
  signal?.throwIfAborted()
  const scan = new PluginScan(signal)
  const plugins = budget.remaining > 0 ? await listEnabledInstalledPlugins({ cwd }, scan) : []
  for (const plugin of plugins) {
    signal?.throwIfAborted()
    if (budget.remaining <= 0) break
    const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace, scan)
    signal?.throwIfAborted()
    await add(plugin.installPath, pluginSkillRefs(plugin.installPath, manifest), 'plugin:' + plugin.key, true)
  }
  signal?.throwIfAborted()
  return textResult(JSON.stringify({ skills: [...skills.values()], incomplete: budget.incomplete }))
}
