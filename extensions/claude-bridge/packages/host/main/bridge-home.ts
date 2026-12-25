// Where a person keeps their plugins and what goes with them. The host asks
// here for every path under the person's home and builds none itself.
import os from 'os'
import path from 'path'

function filesOf(root: string) {
  const plugins = path.join(root, 'plugins')
  return {
    root,
    /** Which plugins are on and their options; the person's hooks and permissions. */
    settings: path.join(root, 'settings.json'),
    /** Secret plugin options and connector sign-ins. */
    credentials: path.join(root, '.credentials.json'),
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

/** Claude Code's own folder. */
export const claudeHome = () => filesOf(path.join(os.homedir(), '.claude'))
