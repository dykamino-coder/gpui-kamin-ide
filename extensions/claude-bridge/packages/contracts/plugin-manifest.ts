// Plugin manifests, in Codex's load order (codex-rs find_plugin_manifest_path),
// so one plugin reads the same on every engine. Pure: callers read the files.

export type PluginManifestFormat = 'agent-plugins' | 'codex' | 'claude' | 'cursor'

export const AGENT_PLUGIN_SCHEMAS: readonly string[] = ['https://agent-plugins.org/schemas/1.0.0/plugin.schema.json']
const AGENT_PLUGIN_SCHEMA_PREFIX = 'https://agent-plugins.org/schemas/'

export const PLUGIN_MANIFEST_CANDIDATES: readonly { path: string; format: PluginManifestFormat }[] = [
  { path: 'plugin.json', format: 'agent-plugins' },
  { path: '.codex-plugin/plugin.json', format: 'codex' },
  { path: '.claude-plugin/plugin.json', format: 'claude' },
  { path: '.cursor-plugin/plugin.json', format: 'cursor' },
]

export const PLUGIN_MARKETPLACE_CANDIDATES: readonly string[] = [
  '.agents/plugins/marketplace.json',
  '.agents/plugins/api_marketplace.json',
  '.claude-plugin/marketplace.json',
  '.cursor-plugin/marketplace.json',
]

export type AgentPluginSchemaStatus = 'supported' | 'unsupported' | 'unrelated'

/** A root `plugin.json` is a manifest only when it names an Agent Plugins schema. */
export function agentPluginSchemaStatus(value: unknown): AgentPluginSchemaStatus {
  const schema = record(value)?.$schema
  if (typeof schema !== 'string') return 'unrelated'
  if (AGENT_PLUGIN_SCHEMAS.includes(schema)) return 'supported'
  return schema.startsWith(AGENT_PLUGIN_SCHEMA_PREFIX) ? 'unsupported' : 'unrelated'
}

export interface PluginManifestChoice {
  path: string
  format: PluginManifestFormat
  manifest: Record<string, unknown>
  /** A manifest this reader cannot load. */
  error?: string
}

/** The first loadable candidate; undefined for a manifest-less plugin. */
export function choosePluginManifest(read: (relativePath: string) => unknown): PluginManifestChoice | undefined {
  for (const candidate of PLUGIN_MANIFEST_CANDIDATES) {
    const manifest = record(read(candidate.path))
    if (!manifest) continue
    if (candidate.format === 'agent-plugins') {
      const status = agentPluginSchemaStatus(manifest)
      if (status === 'unrelated') continue
      if (status === 'unsupported') {
        return { ...candidate, manifest, error: `unsupported Agent Plugins schema ${String(manifest.$schema)}; supported: ${AGENT_PLUGIN_SCHEMAS.join(', ')}` }
      }
    }
    return { ...candidate, manifest }
  }
  return undefined
}

/** Manifest fields a plugin can declare that Bridge does not carry to any engine. */
export function manifestFieldsNotCarried(manifest: Record<string, unknown>): string[] {
  const notCarried: string[] = []
  if (manifest.apps !== undefined) notCarried.push('apps: ChatGPT app connectors have no Bridge equivalent')
  if (record(manifest.interface)?.defaultPrompt !== undefined) notCarried.push('interface.defaultPrompt: starter prompts are not shown')
  return notCarried
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}
