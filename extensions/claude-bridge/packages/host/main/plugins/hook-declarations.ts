// The hooks a plugin declares. They run on every engine. A plugin with a manifest
// for Claude and another for Codex describes the same work twice, so the second
// one adds only the events that the first lacks, and these for ChatGPT chats.
import path from 'node:path'
import { codexPluginManifest } from '@kamin/bridge-contracts/plugin-manifest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { safeResolve } from '../sync/plugin-files'
import { pluginFileReader } from './manifest-file'

export type HookSettings = Record<string, unknown[]>
type FileReader = (relative: string) => unknown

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

/** `manifest`: the effective one (effective-manifest.ts). A group with `engines` is for these only. */
export function collectPluginHooks(pluginRoot: string, manifest: Record<string, unknown>, read = pluginFileReader(pluginRoot)): HookSettings {
  const hooks = declared(pluginRoot, [DEFAULT_FILE, ...LEGACY_FILES], manifest.hooks, read)
  // As Codex does: what its manifest names replaces the default file, which is read above.
  const codex = declared(pluginRoot, [], codexPluginManifest(read)?.manifest.hooks, read)
  for (const [event, groups] of Object.entries(codex)) {
    if (!Object.hasOwn(hooks, event)) hooks[event] = groups.map(group => ({ ...(group as object), engines: ['codex'] satisfies AgentEngineId[] }))
  }
  return hooks
}
