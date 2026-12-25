// The values a person gave a plugin's options.
import os from 'os'
import path from 'path'
import { readEffectivePluginManifestSync } from './effective-manifest'
import { installedPluginDir } from './installed'
import { readPluginJson } from './json-file'
import { splitPluginId } from './plugin-id'

/** Load saved user-configurable option values for a plugin — merges
 *  non-sensitive (from `~/.claude/settings.json:pluginConfigs.<id>.options`)
 *  with sensitive (from `~/.claude/.credentials.json:pluginSecrets.<id>`).
 *  `pluginId` is canonical `"<name>@<marketplace>"` — same key the Claude
 *  Code CLI uses. Returns empty object if nothing saved or files missing.
 *
 *  Matches CLI's `loadPluginOptions` behaviour: secure wins on key collision
 *  (the sensitive store overrides any shadow copy in plain settings), and
 *  the merged dictionary is ready for `${user_config.KEY}` substitution. */
export function loadPluginOptions(pluginId: string): Record<string, unknown> {
  const home = path.join(os.homedir(), '.claude')
  return {
    // Schema defaults participate even before the user opens Configure.
    ...defaults(pluginId),
    ...entriesOf(readPluginJson(path.join(home, 'settings.json'))?.pluginConfigs?.[pluginId]?.options),
    ...entriesOf(readPluginJson(path.join(home, '.credentials.json'))?.pluginSecrets?.[pluginId]),
  }
}

const entriesOf = (value: unknown): object => (value && typeof value === 'object' && !Array.isArray(value) ? value : {})

function defaults(pluginId: string): Record<string, unknown> {
  const root = installedPluginDir(pluginId)
  if (!root) return {}
  const { name, marketplace } = splitPluginId(pluginId)
  const out: Record<string, unknown> = {}
  for (const [key, spec] of Object.entries(entriesOf(readEffectivePluginManifestSync(root, name, marketplace).userConfig)))
    if (spec && typeof spec === 'object' && 'default' in spec) out[key] = spec.default
  return out
}

/** Substitute `${user_config.KEY}` tokens in a string with values from the
 *  plugin's saved options. Missing keys stay literal — matches CLI's
 *  content-safe variant (`substituteUserConfigInContent`), rather than the
 *  throw-on-missing variant used at MCP config parse. Plugin authors whose
 *  `${user_config.X}` lingered as literal in the final command get a clear
 *  signal something went wrong. */
export function substituteUserConfig(value: string, options: Record<string, unknown>): string {
  return value.replace(/\$\{user_config\.([^}]+)\}/g, (match, key) => {
    if (key in options) return String(options[key])
    return match
  })
}
