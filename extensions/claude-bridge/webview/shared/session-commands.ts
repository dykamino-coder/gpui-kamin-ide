import type { AgentEngineInfo } from './types'

export interface SlashCommand {
  name: string
  description: string
}

// Full set mirrored from claude-code-src/src/commands — user-facing REPL
// commands. Some internal/experimental entries (bridge-kick, heapdump,
// init-verifiers, thinkback-play, stickers, install) are omitted here.
export const SLASH_COMMANDS: SlashCommand[] = [
  { name: '/add-dir', description: 'Add a new working directory' },
  { name: '/advisor', description: 'Configure the advisor model' },
  { name: '/agents', description: 'Manage agent configurations' },
  { name: '/branch', description: 'Create a branch of the current conversation at this point' },
  { name: '/brief', description: 'Toggle brief-only mode' },
  { name: '/btw', description: 'Ask a quick side question without interrupting the main conversation' },
  { name: '/bug', description: 'Report a bug' },
  { name: '/chrome', description: 'Claude in Chrome (Beta) settings' },
  { name: '/clear', description: 'Clear conversation history and free up context' },
  { name: '/color', description: 'Set the prompt bar color for this session' },
  { name: '/commit', description: 'Create a git commit' },
  { name: '/commit-push-pr', description: 'Commit, push, and open a PR' },
  { name: '/compact', description: 'Clear conversation history but keep a summary in context. Optional: /compact [instructions]' },
  { name: '/config', description: 'Open config panel' },
  { name: '/context', description: 'Visualize current context usage as a colored grid' },
  { name: '/copy', description: "Copy Claude's last response to clipboard (or /copy N for the Nth-latest)" },
  { name: '/cost', description: 'Show the total cost and duration of the current session' },
  { name: '/desktop', description: 'Continue the current session in Claude Desktop' },
  { name: '/diff', description: 'View uncommitted changes and per-turn diffs' },
  { name: '/doctor', description: 'Diagnose and verify your Claude Code installation and settings' },
  { name: '/effort', description: 'Set effort level for model usage' },
  { name: '/exit', description: 'Exit the REPL' },
  { name: '/export', description: 'Export the current conversation to a file or clipboard' },
  { name: '/cd', description: 'Change the working directory' },
  { name: '/fast', description: 'Toggle fast mode (Opus with faster output)' },
  { name: '/feedback', description: 'Submit feedback about Claude Code' },
  { name: '/files', description: 'List all files currently in context' },
  { name: '/help', description: 'Show help and available commands' },
  { name: '/hooks', description: 'View hook configurations for tool events' },
  { name: '/ide', description: 'Manage IDE integrations and show status' },
  { name: '/init', description: 'Initialize a new CLAUDE.md file with codebase documentation' },
  { name: '/insights', description: 'Generate a report analyzing your Claude Code sessions' },
  { name: '/install-github-app', description: 'Set up Claude GitHub Actions for a repository' },
  { name: '/install-slack-app', description: 'Install the Claude Slack app' },
  { name: '/keybindings', description: 'Open or create your keybindings configuration file' },
  { name: '/login', description: 'Sign in to your Anthropic account' },
  { name: '/logout', description: 'Sign out from your Anthropic account' },
  { name: '/mcp', description: 'Manage MCP servers' },
  { name: '/memory', description: "Edit Claude's memory files (CLAUDE.md)" },
  { name: '/mobile', description: 'Show QR code to download the Claude mobile app' },
  { name: '/model', description: 'Set the AI model for this conversation' },
  { name: '/output-style', description: 'Deprecated: use /config to change output style' },
  { name: '/passes', description: 'Show available referrer-reward passes' },
  { name: '/permissions', description: 'Manage allow & deny tool permission rules' },
  { name: '/plan', description: 'Enable plan mode or view the current session plan' },
  { name: '/plugin', description: 'Manage Claude Code plugins' },
  { name: '/pr-comments', description: 'Get comments from a GitHub pull request' },
  { name: '/privacy-settings', description: 'View and update your privacy settings' },
  { name: '/quit', description: 'Exit Claude Code' },
  { name: '/rate-limit-options', description: 'Show options when rate limit is reached' },
  { name: '/release-notes', description: 'View release notes' },
  { name: '/reload-plugins', description: 'Activate pending plugin changes in the current session' },
  { name: '/remote-control', description: 'Remote-control (bridge) settings' },
  { name: '/remote-env', description: 'Configure the default remote environment for teleport sessions' },
  { name: '/recap', description: 'Show a recap of recent work in this session' },
  { name: '/reload-skills', description: 'Reload skills from disk into the current session' },
  { name: '/rename', description: 'Rename the current conversation' },
  { name: '/resume', description: 'Resume a previous conversation' },
  { name: '/review', description: 'Review a pull request' },
  { name: '/goal', description: 'Set a goal the session keeps working toward' },
  { name: '/sandbox', description: 'Toggle sandboxed command execution' },
  { name: '/security-review', description: 'Complete a security review of the pending changes on the current branch' },
  { name: '/session', description: 'Show remote session URL and QR code' },
  { name: '/skills', description: 'List available skills' },
  { name: '/stats', description: 'Show your Claude Code usage statistics and activity' },
  { name: '/status', description: 'Show session status for the current engine' },
  { name: '/statusline', description: "Set up Claude Code's status line UI" },
  { name: '/tag', description: 'Toggle a searchable tag on the current session' },
  { name: '/teleport', description: 'Continue the current session on a remote environment' },
  { name: '/usage-credits', description: 'Configure extra usage to keep working when limits are hit' },
  { name: '/terminal-setup', description: "Configure the terminal for Claude Code's best experience" },
  { name: '/theme', description: 'Change the theme' },
  { name: '/think', description: 'Enable extended thinking' },
  { name: '/think-back', description: 'Your 2025 Claude Code Year in Review' },
  { name: '/ultrareview', description: '~10–20 min · Finds and verifies bugs in your branch (runs on the web)' },
  { name: '/ultraplan', description: '~10–30 min · Drafts an advanced plan you can edit and approve (runs on the web)' },
  { name: '/upgrade', description: 'Upgrade to Max for higher rate limits and more Opus' },
  { name: '/usage', description: 'Show plan usage limits' },
  { name: '/version', description: 'Print the version this session is running (not what autoupdate downloaded)' },
  { name: '/vim', description: 'Toggle between Vim and Normal editing modes' },
  { name: '/voice', description: 'Toggle voice mode' },
  { name: '/web-setup', description: 'Setup Claude Code on the web (requires connecting your GitHub account)' },
]

interface SkillRow { name: string; source?: string; description?: string; displayName?: string; argumentHint?: string }

export function skillCommands(list: SkillRow[]): SlashCommand[] {
  interface Raw { name: string; source: string; description: string; displayName?: string; argumentHint?: string }
  const raws: Raw[] = list.map((s: SkillRow) => ({
    name: String(s.name),
    source: typeof s.source === 'string' ? s.source : 'user',
    description: s.description || '',
    displayName: typeof s.displayName === 'string' ? s.displayName : undefined,
    argumentHint: typeof s.argumentHint === 'string' ? s.argumentHint : undefined,
  }))

  function canonicalName(r: Raw): string | null {
    if (!r.source.startsWith('plugin:')) return null
    const pluginName = r.source.slice('plugin:'.length)
    const slug = r.name.replace(/\//g, ':')
    return `${pluginName}:${slug}`
  }
  function shortName(r: Raw): string | null {
    if (!r.source.startsWith('plugin:')) return r.displayName ?? r.name
    return r.displayName ?? null
  }

  // Tally displayName collisions among plugin rows so we can fall back to
  // the canonical form for the duplicates.
  const shortCount = new Map<string, number>()
  for (const r of raws) {
    const sh = shortName(r)
    if (sh) shortCount.set(sh, (shortCount.get(sh) ?? 0) + 1)
  }

  return raws.map(r => {
    const isPlugin = r.source.startsWith('plugin:')
    const pluginName = isPlugin ? r.source.slice('plugin:'.length) : ''
    const sh = shortName(r)
    const canon = canonicalName(r)
    let slashName: string
    if (isPlugin) {
      // Collision → use canonical `/<plugin>:<slug>` for unambiguous
      // routing. Otherwise prefer the short frontmatter name, falling
      // back to canonical if the plugin didn't supply one.
      slashName = sh && (shortCount.get(sh) ?? 0) > 1
        ? `/${canon}`
        : `/${sh ?? canon}`
    } else {
      slashName = `/${sh}`
    }
    let description = isPlugin
      ? `(${pluginName}) ${r.description || 'Plugin skill'}`
      : (r.description || 'User skill')
    if (r.argumentHint) description += ` (${r.argumentHint})`
    return { name: slashName, description }
  })
}

/** This is also the conversation menu's allowlist; server administration stays out. */
export function chatCommands(info: AgentEngineInfo, skills: SlashCommand[] = []): SlashCommand[] {
  const allowed = new Set(info.chatCommands ?? [])
  const builtIns = new Set(SLASH_COMMANDS.map(command => command.name))
  return [
    ...SLASH_COMMANDS.filter(command => allowed.has(command.name)),
    ...(info.supportsUserCommands ? skills.filter(command => !builtIns.has(command.name)) : []),
  ]
}

/** The same catalog and user commands displayed by the conversation's menu. */
export function sessionHelp(commands: SlashCommand[]): string {
  return [
    'Conversation commands',
    ...commands.map(command => `${command.name} — ${command.description}`),
    '',
    'Chat keys',
    'Enter — send; Shift+Enter — new line',
    '↑ / ↓ — select a command; Tab / Enter — insert the selected command',
    'Esc — close the command menu',
    '',
    'Source: conversation command menu (CLI commands and installed user commands).',
    'Open the terminal for interactive CLI help and terminal key bindings.',
  ].join('\n')
}

