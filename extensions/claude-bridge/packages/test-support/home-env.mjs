import path from 'node:path'

// Provider overrides must not let an inherited operator profile escape HOME.
export const providerHomeKeys = [
  'BRIDGE_CODEX_HOME',
  'BRIDGE_ANTIGRAVITY_HOME',
  'CODEX_HOME',
  'CODEX_SQLITE_HOME',
  'CLAUDE_CONFIG_DIR',
  'ANTIGRAVITY_APP_DATA_DIR',
  'BRIDGE_FAKE_CLI_HOME',
  'KAMIN_CACHE_DIR',
  'WORKSPACE_STORAGE',
  'BRIDGE_PREVIEW_ROOT',
  'BRIDGE_LIFECYCLE_LOG_DIR',
]

/** Also use for fixture children that deliberately whitelist their environment. */
export function homeEnvironment(home) {
  return {
    HOME: home,
    USERPROFILE: home,
    HOMEDRIVE: path.parse(home).root.replace(/[\\/]$/, ''),
    HOMEPATH: home.slice(path.parse(home).root.length - 1),
    APPDATA: path.join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: path.join(home, 'AppData', 'Local'),
    // Session fixtures include their cwd again in a session-directory slug.
    // Reuse this process-owned directory instead of deepening Windows paths.
    TEMP: home,
    TMPDIR: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    XDG_DATA_HOME: path.join(home, '.local', 'share'),
    XDG_STATE_HOME: path.join(home, '.local', 'state'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    XDG_RUNTIME_DIR: path.join(home, '.run'),
  }
}
