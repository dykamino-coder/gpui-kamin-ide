// Everything Bridge can bring from Claude Code. Its folder is only read.
import fs from 'node:fs'
import path from 'node:path'
import type { SourceList } from '@kamin/bridge-contracts/extension-source'
import { bridgeHome, claudeHome } from '../bridge-home'
import { readJsonObject } from '../json-settings'
import { findConnectors } from './connectors'
import { entries, findFiles, instructionsAt, pages, type Place } from './files'
import { objectOf, type Context, type Found, type Json } from './found'
import type { SourceFolder } from './moved-paths'
import { findPlugins } from './plugins'
import { findSettings } from './settings'

export const claudeFolders = (): SourceFolder[] =>
  [{ root: claudeHome().root, kinds: { skills: 'skill', commands: 'command', agents: 'agent', rules: 'rule', plugins: 'plugin' } }]

async function places(): Promise<Place[]> {
  const theirs = claudeHome()
  const own = bridgeHome()
  const instructions = ['CLAUDE.md', 'AGENTS.md'].find((name) => fs.existsSync(path.join(theirs.root, name)))
  return [
    ...await entries('skill', theirs.skills, own.skills),
    ...await pages('command', theirs.commands, own.commands),
    ...await entries('agent', theirs.agents, own.agents),
    ...await pages('rule', theirs.rules, own.rules),
    ...(instructions ? [instructionsAt(path.join(theirs.root, instructions))] : []),
  ]
}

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
  const files = await places().then((all) => findFiles(context, all, failed)).catch((error) => {
    failed(home.root, error)
    return []
  })
  const plugins = await findPlugins(context, { root: home.root, data: home.pluginData, settings, credentials, marketplaces, installed })
  return { found: [...plugins, ...files, ...findSettings(context, settings), ...findConnectors(context, { settings, connectors: all, credentials })], unreadable }
}
