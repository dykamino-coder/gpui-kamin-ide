/** Only a foreground display with a single literal operand. Shell expansion,
 * pipelines, redirection and directory changes cannot establish the path. */
export function bashFile(input: object, output: unknown): string | undefined {
  const { command, run_in_background, cwd } = input as Record<string, unknown>
  if (typeof command !== 'string' || run_in_background || cwd || /[\r\n]/.test(command)) return
  const display = /^(cat|bat|nl|head|tail|tac)[ \t]+/.exec(command.trimStart())
  if (!display) return
  let operand = command.trim().slice(display[0].length)
  const options =
    display[1] === 'head' || display[1] === 'tail'
      ? /^(?:-n[ \t]*[0-9]+|-\d+|--lines=\d+)[ \t]+/
      : display[1] === 'cat'
        ? /^(?:-[AnbeEstTuv]+|--number)[ \t]+/
        : display[1] === 'bat'
          ? /^(?:-[np]+|--number|--plain)[ \t]+/
          : undefined
  while (options?.test(operand)) operand = operand.replace(options, '')
  const end = /^--[ \t]+/.exec(operand)
  if (end) operand = operand.slice(end[0].length)
  const path = /^(?:"([^"\\$`]+)"|'([^']+)'|((?:\\[ \t]|[^\s\\'"$`|<>&;*?[\](){}~#!])+))$/.exec(operand)
  const file = path?.[1] ?? path?.[2] ?? path?.[3]?.replace(/\\([ \t])/g, '$1')
  if (!file || file === '-' || (!end && file.startsWith('-')) || !output) return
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
