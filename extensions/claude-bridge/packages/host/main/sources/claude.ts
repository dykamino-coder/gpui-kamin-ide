// Everything Bridge can bring from Claude Code. Its folder is only read.
import path from 'node:path'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { claudeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { findConnectors } from './claude-connectors'
import { findFiles } from './claude-files'
import { findPlugins } from './claude-plugins'
import { findSettings } from './claude-settings'
import { objectOf, type Context, type Found, type Json } from './found'

export async function findInClaude(context: Context): Promise<{ found: Found[]; unreadable: SourceList['unreadable'] }> {
  const home = claudeHome()
  const unreadable: SourceList['unreadable'] = []
  const failed = (file: string, error: unknown) => {
    unreadable.push({ file, error: error instanceof Error ? error.message : String(error) })
  }
  const read = (file: string): Json => {
    try { return readJsonObject(file) } catch (error) {
      failed(file, error)
      return {}
    }
  }
  const settings = read(home.settings)
  const [older, connectors, credentials] = [read(path.join(home.root, '.claude.json')), read(home.connectors), read(home.credentials)]
  const [marketplaces, installed] = [read(home.knownMarketplaces), read(home.installedPlugins)]
  // Bridge took a connector that is in both files from the older place.
  const all = { ...connectors, mcpServers: { ...objectOf(connectors.mcpServers), ...objectOf(older.mcpServers) } }
  const files = await findFiles(context, failed).catch((error) => {
    failed(home.root, error)
    return []
  })
  const plugins = await findPlugins(context, { settings, credentials, marketplaces, installed })
  return { found: [...plugins, ...files, ...findSettings(context, settings), ...findConnectors(context, { settings, connectors: all, credentials })], unreadable }
}
