// Where a person keeps their plugins, skills, connectors and what goes with
// them. Ask here for a path under the person's home, do not build one.
import os from 'os'
import path from 'path'

export type HomeFiles = ReturnType<typeof filesOf>

function filesOf(root: string, credentials: string) {
  const plugins = path.join(root, 'plugins')
  return {
    root,
    /** Which plugins are on and their options; the person's hooks and permissions. */
    settings: path.join(root, 'settings.json'),
    /** Secret plugin options and connector sign-ins. */
    credentials: path.join(root, credentials),
    skills: path.join(root, 'skills'),
    commands: path.join(root, 'commands'),
    agents: path.join(root, 'agents'),
    rules: path.join(root, 'rules'),
    plugins,
    installedPlugins: path.join(plugins, 'installed_plugins.json'),
    knownMarketplaces: path.join(plugins, 'known_marketplaces.json'),
    marketplaces: path.join(plugins, 'marketplaces'),
    /** Files of installed plugins, `<marketplace>/<plugin>/<version>`. */
    pluginCache: path.join(plugins, 'cache'),
    /** What a plugin keeps for itself between runs. */
    pluginData: path.join(plugins, 'data'),
  }
}

/** Claude Code's own files. Its connectors lie beside its folder. */
export const claudeHome = (home = os.homedir()) => ({
  ...filesOf(path.join(home, '.claude'), '.credentials.json'),
  connectors: path.join(home, '.claude.json'),
})

/** Bridge's own files. */
export const bridgeHome = () => {
  const files = filesOf(process.env.KBRIDGE_HOME || path.join(os.homedir(), '.kbridge'), 'credentials.json')
  return {
    ...files,
    /** Plugins a marketplace takes from repositories of their own. */
    pluginSources: path.join(files.plugins, 'sources'),
    /** In the form of Claude Code's file: `mcpServers` and, by folder, `projects`. */
    connectors: path.join(files.root, 'mcp.json'),
    /** What was brought from other programs (sources/ledger.ts). */
    sources: path.join(files.root, 'sources.json'),
  }
}
