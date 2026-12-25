// The hooks a plugin declares, and for which engines. A plugin with a manifest
// for Claude and another for Codex means each one's hooks for that program only;
// a hook that both declare is one hook of every engine.
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { codexPluginManifest } from '@kamin/bridge-contracts/plugin-manifest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { safeResolve } from '../sync/plugin-files'
import { pluginFileReader } from './manifest-file'

export type HookSettings = Record<string, unknown[]>
type FileReader = (relative: string) => unknown
type Group = { hooks?: unknown[]; matcher?: unknown; engines?: AgentEngineId[] }

const CODEX: AgentEngineId[] = ['codex']
const OTHERS: AgentEngineId[] = ['claude', 'antigravity']
const DEFAULT_FILE = 'hooks/hooks.json'
/** Read by older builds of Bridge. */
const LEGACY_FILES = ['hooks.json', '.claude-plugin/hooks.json']

function append(target: HookSettings, source: unknown): void {
  if (!source || typeof source !== 'object' || Array.isArray(source)) return
  const { hooks } = source as { hooks?: unknown }
  const events = hooks && typeof hooks === 'object' && !Array.isArray(hooks) ? hooks : source
  for (const [event, groups] of Object.entries(events)) {
    if (Array.isArray(groups)) target[event] = [...(target[event] ?? []), ...groups]
  }
}

/** The declarations of `spec` (a file, an object, or a list of them) after those of `files`. */
function declared(pluginRoot: string, files: readonly string[], spec: unknown, read: FileReader): HookSettings {
  const out: HookSettings = {}
  const seen = new Set<string>()
  for (const item of [...files, ...(Array.isArray(spec) ? spec : [spec])]) {
    if (typeof item !== 'string') { append(out, item); continue }
    const file = safeResolve(pluginRoot, item)
    if (!file || seen.has(file)) continue
    seen.add(file)
    append(out, read(path.relative(pluginRoot, file).replaceAll('\\', '/')))
  }
  return out
}

const handlersOf = (group: unknown): unknown[] => {
  const hooks = (group as Group | null)?.hooks
  return Array.isArray(hooks) ? hooks : []
}

/** The groups of `settings`, each handler that `other` lacks marked with the engines it is for. */
function marked(settings: HookSettings, other: HookSettings, engines: AgentEngineId[], shared: boolean): HookSettings {
  const out: HookSettings = {}
  for (const [event, groups] of Object.entries(settings)) {
    const kept = groups.flatMap(group => {
      const handlers = handlersOf(group)
      const same = (other[event] ?? []).filter(row => (row as Group | null)?.matcher === (group as Group | null)?.matcher).flatMap(handlersOf)
      const common = handlers.filter(handler => same.some(one => isDeepStrictEqual(one, handler)))
      const own = handlers.filter(handler => !common.includes(handler))
      return [
        ...(shared && common.length ? [{ ...(group as Group), hooks: common }] : []),
        ...(own.length ? [{ ...(group as Group), hooks: own, engines }] : []),
      ]
    })
    if (kept.length) out[event] = kept
  }
  return out
}

/** `manifest`: the effective one (effective-manifest.ts). A group with `engines` is for these only. */
export function collectPluginHooks(pluginRoot: string, manifest: Record<string, unknown>, read = pluginFileReader(pluginRoot)): HookSettings {
  const hooks = declared(pluginRoot, [DEFAULT_FILE, ...LEGACY_FILES], manifest.hooks, read)
  const codex = codexPluginManifest(read)?.manifest
  if (!codex) return hooks
  // As Codex does: what its manifest names replaces the default file.
  const own = declared(pluginRoot, codex.hooks === undefined ? [DEFAULT_FILE] : [], codex.hooks, read)
  const out = marked(hooks, own, OTHERS, true)
  for (const [event, groups] of Object.entries(marked(own, hooks, CODEX, false))) out[event] = [...(out[event] ?? []), ...groups]
  return out
}
