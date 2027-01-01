// The values a person gave a plugin's options.
import { readEffectivePluginManifestSync } from './effective-manifest'
import { installedPluginDir, savedPluginOptions } from './installed'
import { splitPluginId } from './plugin-id'
import { isRecord } from '@kamin/bridge-contracts/is-record'

/** Load saved user-configurable option values for a plugin — merges
 *  non-sensitive (`settings.json:pluginConfigs.<id>.options`) with sensitive
 *  (`pluginSecrets.<id>` of the credentials file).
 *  `pluginId` is canonical `"<name>@<marketplace>"` — same key the Claude
 *  Code CLI uses. Returns empty object if nothing saved or files missing.
 *
 *  Matches CLI's `loadPluginOptions` behaviour: secure wins on key collision
 *  (the sensitive store overrides any shadow copy in plain settings), and
 *  the merged dictionary is ready for `${user_config.KEY}` substitution. */
export function loadPluginOptions(pluginId: string): Record<string, unknown> {
  const { options, secrets } = savedPluginOptions(pluginId)
  return {
    // Schema defaults participate even before the user opens Configure.
    ...defaults(pluginId),
    ...options,
    ...secrets,
  }
}

const entriesOf = (value: unknown): object => (isRecord(value) ? value : {})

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
