import { SHELL_DEFAULT_MS, SHELL_MAX_MS } from '@kamin/bridge-contracts/shell-limits'

const limits = `default ${SHELL_DEFAULT_MS / 60_000} minutes, maximum ${SHELL_MAX_MS / 60_000} minutes`
export const COMMAND_LIMITS = `Foreground commands and MCP background tasks share the command timeout (${limits}). An earlier task deadline takes precedence.`

export function taskShellGuidance(names: string, tools?: readonly string[]): string {
  const output =
    !tools || tools.includes('BashOutput') ? ' For a status check use BashOutput with the task ID as bash_id.' : ''
  return `With MCP Tasks support, ${names} foreground calls finish inline within two minutes or return a durable MCP task. \`run_in_background: true\` returns a task immediately. The CLI receives completion notifications and uses tasks/get for output and tasks/cancel for cancellation.${output} ${COMMAND_LIMITS}`
}

export function legacyShellGuidance(names: string, tools?: readonly string[]): string {
  const output =
    !tools || tools.includes('BashOutput')
      ? 'Poll BashOutput for new output using bash_id.'
      : 'Prefer foreground execution.'
  const stop = !tools || tools.includes('KillShell') ? ' Use KillShell with bash_id to stop it.' : ''
  return `Without MCP Tasks support, ${names} run_in_background:true returns a client-side bash_id. ${output}${stop} There is no automatic completion notification.`
}

export function claudeOutputGuidance(tools?: readonly string[]): string {
  const shell =
    !tools || tools.includes('BashOutput')
      ? ' For Bridge shell output use mcp__user-tools__BashOutput with bash_id.'
      : ''
  return `Do not call TaskOutput even if older history mentions it. Claude Code removed it.${shell} For subagents use their completion messages or project_session_read with the current session and agent_id.`
}

export const SHELL_INPUT = {
  type: 'object',
  properties: {
    command: { type: 'string', description: 'The command to execute' },
    timeout: {
      type: 'number',
      description: `Optional command timeout in milliseconds (${limits}). Applies to foreground commands and MCP background tasks.`,
    },
    description: { type: 'string', description: 'Clear, concise description of what this command does' },
    run_in_background: {
      type: 'boolean',
      description:
        'Return a task immediately with MCP Tasks support. Use tasks/get for output and tasks/cancel to stop it. Without Tasks support, use BashOutput and KillShell with the returned bash_id.',
    },
  },
  required: ['command'],
}
