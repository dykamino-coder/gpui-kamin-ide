import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { readEffectivePluginManifest } from './plugins/effective-manifest'
import { listEnabledInstalledPlugins } from './plugins/enabled'
import { loadPluginOptions, substituteUserConfig } from './plugins/options'

export interface PluginLspConfig {
  id: string
  pluginId: string
  pluginRoot: string
  serverKey: string
  command: string
  args: string[]
  extensionToLanguage: Record<string, string>
  env: Record<string, string>
  initializationOptions?: unknown
  settings?: unknown
  workspaceFolder?: string
  transport: 'stdio' | 'socket'
  startupTimeout: number
  shutdownTimeout: number
  restartOnCrash: boolean
  maxRestarts: number
  diagnostics: boolean
}

export function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate))
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))
}

function readJson(filePath: string): unknown {
  try { return JSON.parse(fs.readFileSync(filePath, 'utf-8')) } catch { return null }
}

function collectConfigMap(target: Record<string, unknown>, value: unknown): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  for (const [key, config] of Object.entries(value as Record<string, unknown>)) {
    if (config && typeof config === 'object' && !Array.isArray(config)) target[key] = config
  }
}

export async function discoverPluginLspConfigs(): Promise<PluginLspConfig[]> {
  const out: PluginLspConfig[] = []
  for (const plugin of await listEnabledInstalledPlugins()) {
    const manifest = await readEffectivePluginManifest(plugin.installPath, plugin.name, plugin.marketplace)
    const rawMap: Record<string, unknown> = {}
    collectConfigMap(rawMap, readJson(path.join(plugin.installPath, '.lsp.json')))

    const declared = manifest.lspServers
    const declarations = Array.isArray(declared) ? declared : declared === undefined ? [] : [declared]
    for (const item of declarations) {
      if (typeof item === 'string') {
        const resolved = path.resolve(plugin.installPath, item)
        if (isInside(plugin.installPath, resolved)) collectConfigMap(rawMap, readJson(resolved))
      } else {
        collectConfigMap(rawMap, item)
      }
    }

    const options = loadPluginOptions(plugin.key)
    for (const [serverKey, raw] of Object.entries(rawMap)) {
      const config = raw as Record<string, any>
      if (typeof config.command !== 'string' || !config.command.trim()) continue
      if (!config.extensionToLanguage || typeof config.extensionToLanguage !== 'object' || Array.isArray(config.extensionToLanguage)) continue
      const subst = (value: string, project = '${CLAUDE_PROJECT_DIR}'): string => substituteUserConfig(value, options)
        .replace(/\$\{CLAUDE_PLUGIN_ROOT\}/g, plugin.installPath)
        .replace(/\$\{CLAUDE_PLUGIN_DATA\}/g, path.join(os.homedir(), '.claude', 'plugins', 'data', plugin.key.replace(/[^a-zA-Z0-9\-_]/g, '-')))
        .replace(/\$\{CLAUDE_PROJECT_DIR\}/g, project)
        .replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match: string, name: string) =>
          name === 'CLAUDE_PROJECT_DIR' ? match : (process.env[name] ?? ''))
      const env: Record<string, string> = {}
      for (const [key, value] of Object.entries(config.env ?? {})) if (typeof value === 'string') env[key] = subst(value)
      for (const [key, value] of Object.entries(options)) env[`CLAUDE_PLUGIN_OPTION_${key.toUpperCase()}`] = String(value)
      out.push({
        id: `${plugin.key}/${serverKey}`,
        pluginId: plugin.key,
        pluginRoot: plugin.installPath,
        serverKey,
        command: subst(config.command),
        args: Array.isArray(config.args) ? config.args.filter((v: unknown): v is string => typeof v === 'string').map(v => subst(v)) : [],
        extensionToLanguage: Object.fromEntries(Object.entries(config.extensionToLanguage).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
        env,
        initializationOptions: config.initializationOptions,
        settings: config.settings,
        workspaceFolder: typeof config.workspaceFolder === 'string' ? config.workspaceFolder : undefined,
        transport: config.transport === 'socket' ? 'socket' : 'stdio',
        startupTimeout: typeof config.startupTimeout === 'number' && config.startupTimeout > 0 ? config.startupTimeout : 15_000,
        shutdownTimeout: typeof config.shutdownTimeout === 'number' && config.shutdownTimeout > 0 ? config.shutdownTimeout : 5_000,
        restartOnCrash: config.restartOnCrash !== false,
        maxRestarts: typeof config.maxRestarts === 'number' && config.maxRestarts >= 0 ? Math.floor(config.maxRestarts) : 3,
        diagnostics: config.diagnostics !== false,
      })
    }
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

export function matchLspLanguage(extensionToLanguage: Record<string, string>, file: string): string | null {
  const lower = file.toLowerCase()
  const entries = Object.entries(extensionToLanguage).sort((a, b) => b[0].length - a[0].length)
  for (const [rawExt, language] of entries) {
    const ext = rawExt.toLowerCase().startsWith('.') ? rawExt.toLowerCase() : `.${rawExt.toLowerCase()}`
    if (lower.endsWith(ext)) return language
  }
  return null
}
