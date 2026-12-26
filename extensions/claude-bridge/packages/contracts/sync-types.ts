// What a client uploads of a person's home and of a project (`sync.user`, `sync.project`).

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

/** What a person's home and a project have in common. */
interface SyncScope {
  /** The publisher's original paths, by the path of the component's file here. */
  componentSources?: Record<string, string>
  toolHookPlugins?: Array<{ id: string; sourceRoot: string; hooks: Record<string, unknown[]> }>
  skills: Record<string, string> // relativePath → fileContent
  agents: Record<string, string>
  commands: Record<string, string> // custom slash commands, *.md
  settings?: string // settings.json without what stays on the person's machine
  claudeMd?: string // CLAUDE.md and AGENTS.md of the home together, or the project's root CLAUDE.md
  agentsMd?: string // the project's root AGENTS.md (used only without a CLAUDE.md)
}

export interface SyncUserData extends SyncScope {
  rules?: Record<string, string>
  plugins: Record<string, SyncPluginData> // pluginId → namespaced proxy-plugin snapshot
}

export interface SyncProjectData extends SyncScope {
  rules: Record<string, string>
  plugins?: Record<string, SyncPluginData>
  /** This project has the person's own plugins: the server takes them from the user's upload. */
  userPlugins?: true
  localSettings?: string // the server's part of .claude/settings.local.json
  allowedHooks?: string // {hooks} of both files that the person allowed
  dotClaudeMd?: string // .claude/CLAUDE.md
  dotAgentsMd?: string // .claude/AGENTS.md
  claudeJson?: string // .claude.json
  projectPath: string // for identification
}
