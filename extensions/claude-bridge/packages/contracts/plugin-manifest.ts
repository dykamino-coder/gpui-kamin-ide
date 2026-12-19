// Where a plugin declares itself. Claude Code reads `.claude-plugin/plugin.json`
// (code.claude.com plugins reference); Codex reads, in this order, a root
// `plugin.json` that names an Agent Plugins schema, then `.codex-plugin/`,
// `.claude-plugin/` and `.cursor-plugin/` (codex-rs find_plugin_manifest_path).
// Bridge loads every plugin the way Codex does, so one plugin reads the same on
// every engine. Pure: the host and the server read the files themselves.

export type PluginManifestFormat = 'agent-plugins' | 'codex' | 'claude' | 'cursor'

/** The Agent Plugins schemas this reader speaks. */
export const AGENT_PLUGIN_SCHEMAS: readonly string[] = ['https://agent-plugins.org/schemas/1.0.0/plugin.schema.json']
const AGENT_PLUGIN_SCHEMA_PREFIX = 'https://agent-plugins.org/schemas/'

/** Candidates in load order, relative to the plugin root (POSIX separators). */
export const PLUGIN_MANIFEST_CANDIDATES: readonly { path: string; format: PluginManifestFormat }[] = [
  { path: 'plugin.json', format: 'agent-plugins' },
  { path: '.codex-plugin/plugin.json', format: 'codex' },
  { path: '.claude-plugin/plugin.json', format: 'claude' },
  { path: '.cursor-plugin/plugin.json', format: 'cursor' },
]

/** Marketplace catalogues, in Codex's order. */
export const PLUGIN_MARKETPLACE_CANDIDATES: readonly string[] = [
  '.agents/plugins/marketplace.json',
  '.agents/plugins/api_marketplace.json',
  '.claude-plugin/marketplace.json',
  '.cursor-plugin/marketplace.json',
]

export type AgentPluginSchemaStatus = 'supported' | 'unsupported' | 'unrelated'

/** A root `plugin.json` is a plugin manifest only when it names an Agent Plugins
 *  schema; any other root `plugin.json` (an npm package's, say) is not one. */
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
  /** Set when the file is a manifest this reader cannot load (the plugin is shown, not loaded). */
  error?: string
}

/** Picks the manifest from the candidates' parsed contents (undefined: absent or
 *  not a JSON object), in load order. Undefined: a manifest-less plugin, which
 *  loads from the default layout under its directory name. */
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

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined
}
