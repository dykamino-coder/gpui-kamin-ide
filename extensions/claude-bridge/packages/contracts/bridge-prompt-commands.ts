/** Built-in prompt commands of a Claude chat (prepared instructions for the
 * model, not CLI features), offered by Bridge to an engine without them. An
 * engine's command table declares them through `withBridgePrompts`; the texts
 * are Bridge's own (server core/pty/bridge-prompts.ts). An engine's own command
 * of the same name always wins (ChatGPT /review runs app-server's review). */
export interface ChatCommandEntry {
  name: string
  description: string
  /** Bridge sends its prepared instructions to the model for this command. */
  prompt?: true
}

export const BRIDGE_PROMPT_COMMANDS: readonly ChatCommandEntry[] = [
  { name: '/init', description: 'Create an AGENTS.md with documentation of this codebase', prompt: true },
  { name: '/review', description: 'Review a pull request', prompt: true },
  {
    name: '/security-review',
    description: 'Security review of the pending changes on the current branch',
    prompt: true,
  },
  { name: '/pr-comments', description: 'Get comments from a GitHub pull request', prompt: true },
  { name: '/commit', description: 'Create a git commit', prompt: true },
  { name: '/commit-push-pr', description: 'Commit, push, and open a pull request', prompt: true },
]

/** An engine's own commands followed by the prompt commands it does not have. */
export function withBridgePrompts(own: readonly ChatCommandEntry[]): readonly ChatCommandEntry[] {
  const names = new Set(own.map((entry) => entry.name))
  return [...own, ...BRIDGE_PROMPT_COMMANDS.filter((entry) => !names.has(entry.name))]
}
