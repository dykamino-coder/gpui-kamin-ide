export const BASH_ID_REQUIRED =
  'bash_id is required: the numeric id from a legacy run_in_background result. For a background command that returned an MCP task, pass the MCP task id (a UUID such as 56ad45d4-ce5a-…), not the short task name the CLI shows.'

/** The numeric legacy shell id of a BashOutput/KillShell call, or null. Only a
 *  whole number counts: `parseInt` read the leading digit of a task id such as
 *  "7fc6…" as shell 7, so KillShell could stop an unrelated shell. */
export function backgroundShellId(input: { bash_id?: unknown; shell_id?: unknown; id?: unknown }): number | null {
  const raw = input.bash_id ?? input.shell_id ?? input.id
  if (typeof raw === 'number') return Number.isSafeInteger(raw) && raw >= 0 ? raw : null
  const text = typeof raw === 'string' ? raw.trim() : ''
  return /^\d{1,15}$/.test(text) ? Number(text) : null
}
