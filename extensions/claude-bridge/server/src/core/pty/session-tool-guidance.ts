// Each instruction records when its tools are needed. Only Bridge-authored
// guidance affects schema loading. Never scan user or synchronized text.
type Timing = 'startup' | 'conditional'

export function startupTools(...sections: { when: Timing; tools: readonly string[] }[]) {
  return sections.flatMap((section) => (section.when === 'startup' ? section.tools : []))
}

function guidance(when: Timing) {
  return (parts: TemplateStringsArray, ...tools: string[]) => {
    const text = tools.reduce((out, name, i) => out + 'mcp__user-tools__' + name + parts[i + 1], parts[0]!)
    return { when, text, tools }
  }
}

export const WORKSPACE_SKILLS_NAME = 'ListWorkspaceSkills'

export const WORKSPACE_SKILLS_GUIDANCE = guidance(
  'startup',
)`At the start of a task, use ${WORKSPACE_SKILLS_NAME} to discover synchronized user, project and plugin skills. Read their instructions and resources with ${'Read'} using the exact returned bridge-component:// file_path. These are Bridge-owned copies: do not use a native file tool on them. A file a skill references that is not among its returned resources (binary or large files) stays on the client machine: read it with ${'Read'} at the absolute client path from the Bridge sync note in that skill. Follow the applicable skill instructions and normal tool permissions.`

export const SUBAGENT_PROGRESS = guidance(
  'conditional',
)`If a subagent or teammate seems stalled, check native progress first. If the project session tools are available, find this conversation in \`${'project_sessions_list'}\` by its \`self: true\` result, list its subagents with \`${'project_session_subagents'}(session_id)\`, and read a short tail with \`${'project_session_read'}(session_id, agent_id, tail)\`. Timestamps show recorded activity, not execution status. Decide from evidence, not elapsed time; do not start a duplicate.`

// sessionInstructions translates these names to each tool's actual server.
const calls = [
  ['Read', '{file_path}'],
  ['Glob', '{pattern}'],
  ['Grep', '{pattern, glob, output_mode:"content"}'],
  ['TodoList', '{}'],
] as const

export const CODEX_DIRECT_CALLS = {
  when: 'startup',
  calls,
  tools: calls.map(([name]) => name),
} as const
