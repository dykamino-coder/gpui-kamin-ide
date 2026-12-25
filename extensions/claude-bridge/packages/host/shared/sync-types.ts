// ============================================================================
// Sync Types — shared between the VSIX bridge host and bridge server
// ============================================================================

/** Declarative part of an enabled plugin that the remote Claude CLI can load
 *  safely. Executable components (hooks/MCP/LSP/monitors) stay on the local
 *  extension host and are represented separately by `hooks`. Hooks modules
 *  are the exception: they run inside the CLI process, so a plugin that
 *  declares them also carries its file tree in `files`. */
export interface SyncPluginFile {
  encoding: 'utf8' | 'base64'
  content: string
}

export interface SyncPluginData {
  /** Authenticated publisher's original paths, relative to the component root. */
  componentSources?: Record<string, string>
  rules?: Record<string, string>
  id: string
  name: string
  marketplace: string
  sourceRoot: string
  manifest: Record<string, unknown>
  skills: Record<string, string>
  agents: Record<string, string>
  commands: Record<string, string>
  workflows: Record<string, string>
  outputStyles: Record<string, string>
  themes: Record<string, string>
  hooks: Record<string, unknown>
  settings?: string
  /** Hooks module paths relative to the proxy plugin's `hooks/` directory. */
  modules?: string[]
  /** Plugin file tree (relativePath → file), present only with `modules`. */
  files?: Record<string, SyncPluginFile>
}

export interface SyncUserData {
  componentSources?: Record<string, string>
  rules?: Record<string, string>
  toolHookPlugins?: Array<{ id: string; sourceRoot: string; hooks: Record<string, unknown[]> }>
  skills: Record<string, string>   // relativePath → fileContent
  agents: Record<string, string>
  commands: Record<string, string> // ~/.kbridge/commands/*.md — custom slash commands
  plugins: Record<string, SyncPluginData> // pluginId → namespaced proxy-plugin snapshot
  settings?: string
  claudeMd?: string        // CLAUDE.md and AGENTS.md of ~/.kbridge together
}

export interface SyncProjectData {
  componentSources?: Record<string, string>
  plugins?: Record<string, SyncPluginData>
  /** This project has the person's own plugins: the server takes them from the user's upload. */
  userPlugins?: true
  toolHookPlugins?: Array<{ id: string; sourceRoot: string; hooks: Record<string, unknown[]> }>
  skills: Record<string, string>
  rules: Record<string, string>
  agents: Record<string, string>
  commands: Record<string, string> // .claude/commands/*.md
  settings?: string       // .claude/settings.json (hooks and project config)
  localSettings?: string  // the server's part of .claude/settings.local.json
  allowedHooks?: string   // {hooks} of both files that the person allowed
  claudeMd?: string        // root CLAUDE.md
  dotClaudeMd?: string     // .claude/CLAUDE.md
  agentsMd?: string        // root AGENTS.md (CLI fallback when the project has no CLAUDE.md)
  dotAgentsMd?: string     // .claude/AGENTS.md
  claudeJson?: string      // .claude.json
  projectPath: string      // for identification
}
