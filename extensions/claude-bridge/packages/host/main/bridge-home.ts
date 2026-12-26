// Where a person keeps their plugins, skills, connectors and what goes with
// them. Ask here for a path under the person's home, do not build one.
import os from 'os'
import path from 'path'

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

/** Codex's own files. */
export const codexHome = (home = os.homedir()) => {
  const root = process.env.CODEX_HOME || path.join(home, '.codex')
  return {
    root,
    config: path.join(root, 'config.toml'),
    hooks: path.join(root, 'hooks.json'),
    agents: path.join(root, 'agents'),
    /** The folder it shares with other programs, and its own older one. */
    skills: [path.join(home, '.agents', 'skills'), path.join(root, 'skills')],
    pluginCache: path.join(root, 'plugins', 'cache'),
    pluginData: path.join(root, 'plugins', 'data'),
    marketplaces: path.join(root, '.tmp', 'marketplaces'),
  }
}

/** Antigravity's own files. */
export const antigravityHome = (home = os.homedir()) => {
  const root = path.join(home, '.gemini')
  const config = path.join(root, 'config')
  const app = path.join(root, 'antigravity-cli')
  const shared = path.join(home, '.agents')
  return {
    root,
    config,
    /** What only its command line has. */
    app,
    /** What several programs read. */
    shared,
    settings: path.join(app, 'settings.json'),
    /** Which plugins are off. */
    choices: path.join(config, 'config.json'),
    connectors: [path.join(config, 'mcp_config.json'), path.join(app, 'mcp_config.json')],
    skills: [path.join(config, 'skills'), path.join(app, 'skills'), path.join(root, 'skills'), path.join(shared, 'skills')],
    agents: path.join(config, 'agents'),
    rules: path.join(config, 'rules'),
    /** Saved prompts that a slash calls. */
    workflows: [path.join(config, 'global_workflows'), path.join(config, 'workflows')],
    plugins: path.join(config, 'plugins'),
  }
}

/** The `.claude` folder of a project. The one in the home folder belongs to
 *  Claude Code itself: a chat opened there has none. */
export const projectClaudeDir = (folder: string, home = os.homedir()): string | null =>
  path.relative(home, folder) === '' ? null : path.join(folder, '.claude')

/** Bridge's own files. */
export const bridgeHome = (home = os.homedir()) => {
  const files = filesOf(process.env.KBRIDGE_HOME || path.join(home, '.kbridge'), 'credentials.json')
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
