/** Only a foreground display with a single literal operand. Shell expansion,
 * pipelines, redirection and directory changes cannot establish the path. */
export function bashFile(input: object, output: unknown): string | undefined {
  const { command, run_in_background, cwd } = input as Record<string, unknown>
  if (typeof command !== 'string' || run_in_background || cwd || /[\r\n]/.test(command)) return
  const display = /^(?:cat|bat|nl|head|tail|tac)[ \t]+/.exec(command.trimStart())
  if (!display) return
  let operand = command.trim().slice(display[0].length)
  const options = /^(?:-n[ \t]+[0-9]+|-[nbsETv]+|-\d+|--number|--plain)[ \t]+/
  while (options.test(operand)) operand = operand.replace(options, '')
  operand = operand.replace(/^--[ \t]+/, '')
  const path = /^(?:"([^"\\$`]+)"|'([^']+)'|([^\s\\'"$`|<>&;*?[\](){}~#!]+))$/.exec(operand)
  const file = path?.[1] ?? path?.[2] ?? path?.[3]
  if (!file || file.startsWith('-') || !output) return
  const result = output as Record<string, unknown>
  if (result.isError || result.cancelled || result.bash_id || result.exitCode) return
  const text =
    typeof output === 'string'
      ? output
      : Array.isArray(result.content)
        ? result.content
            .filter((b) => b?.type === 'text')
            .map((b) => b.text)
            .join('')
        : typeof result.stdout === 'string'
          ? result.stdout
          : ''
  if (!text.trim() || /^\(.+ completed with no output\)$/.test(text.trim()) || text === result.stderr) return
  return file
}
