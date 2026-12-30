// The CLI echoes the same local command for the person and for an automatic
// reload. Its shape says what ran, never who asked for it.
const echo = /^<command-name>\/reload-skills<\/command-name>(?:\s*<command-args>\s*<\/command-args>)?$/
const success = /^Reloaded skills\b[^<\r\n]*$/

/** Plain lines are command records only in the CLI's local-command channel. */
export function skillReloadPart(raw: string, local: boolean) {
  if (raw.length > 2048 || !raw.includes('skills')) return
  const text = raw.replace(/\x1b\[[0-9;]*m/g, '').trim()
  const stdout = /<local-command-stdout>([^<]+)<\/local-command-stdout>$/.exec(text)
  const head = stdout ? text.slice(0, stdout.index).trim() : text
  const command = echo.test(head.replace('<command-message>reload-skills</command-message>', '').trim()) ||
    (local && head === '/reload-skills')
  if (command && !stdout) return 'echo'
  if (stdout && head && !command) return
  const line = stdout?.[1]?.trim() ?? (local ? text : '')
  if (success.test(line) && !/\b(?:fail(?:ed|ures?)?|errors?|warnings?)\b/i.test(line))
    return command ? 'complete' : 'success'
}
