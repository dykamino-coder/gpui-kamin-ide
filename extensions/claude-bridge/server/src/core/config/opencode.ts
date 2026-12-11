// ============================================================================
// OpenCode Configuration Manager
// ============================================================================

import { readFileSync, existsSync } from 'fs'
import path from 'path'
import os from 'os'

export interface OpenCodeProviderOptions {
  apiKey: string
  baseURL: string
}

export interface OpenCodeConfig {
  [key: string]: unknown
  provider?: {
    [key: string]: unknown
    anthropic?: {
      [key: string]: unknown
      options?: OpenCodeProviderOptions
    }
  }
}

export interface ConfigCheckResult {
  found: boolean
  path: string
  updated: boolean
  error?: string
}

/**
 * Get the OpenCode config directory path (cross-platform)
 * OpenCode uses xdg-basedir which resolves:
 *   Linux:   $XDG_CONFIG_HOME/opencode  or  ~/.config/opencode
 *   macOS:   ~/Library/Preferences/opencode
 *   Windows: $XDG_CONFIG_HOME/opencode  or  ~/.config/opencode  or  %APPDATA%/opencode
 */
function getConfigDir(): string {
  // XDG_CONFIG_HOME takes priority (all platforms)
  if (process.env.XDG_CONFIG_HOME) {
    return path.join(process.env.XDG_CONFIG_HOME, 'opencode')
  }

  const platform = process.platform
  const home = os.homedir()

  if (platform === 'darwin') {
    // macOS: ~/Library/Preferences/opencode
    return path.join(home, 'Library', 'Preferences', 'opencode')
  }

  if (platform === 'win32') {
    // Windows: check ~/.config/opencode first (common with Git Bash / MSYS2)
    const dotConfig = path.join(home, '.config', 'opencode')
    if (existsSync(dotConfig)) {
      return dotConfig
    }
    // Fallback to %APPDATA%/opencode
    if (process.env.APPDATA) {
      return path.join(process.env.APPDATA, 'opencode')
    }
    // Last resort
    return path.join(home, '.config', 'opencode')
  }

  // Linux/other: ~/.config/opencode
  return path.join(home, '.config', 'opencode')
}

/**
 * Get the full path to opencode.json
 */
export function getConfigPath(): string {
  return path.join(getConfigDir(), 'opencode.json')
}

/**
 * Read bridge settings (host/port) from existing opencode.json synchronously.
 * Used at startup to pick up user-configured values before the server starts.
 */
export function readBridgeSettings(): { port?: number; host?: string } {
  try {
    const configPath = getConfigPath()
    if (!existsSync(configPath)) return {}
    const content = readFileSync(configPath, 'utf-8')
    const config: OpenCodeConfig = JSON.parse(content)
    const baseURL = config.provider?.anthropic?.options?.baseURL
    if (!baseURL) return {}
    const url = new URL(baseURL)
    return {
      port: url.port ? parseInt(url.port, 10) : undefined,
      host: url.hostname || undefined,
    }
  } catch {
    return {}
  }
}
