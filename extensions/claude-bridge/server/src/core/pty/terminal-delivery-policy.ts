/** Text only the CLI's own input line understands: a slash command, an
 *  @-mention, a pasted image or an attachment path line, which the CLI expands.
 *  Such a message goes through the terminal on purpose, not as a fallback. */
export function needsTerminalDelivery(text: string): boolean {
  return (
    /^\s*\//.test(text) ||
    /(^|\s)@\S/.test(text) ||
    /\[Image(?:\s|#|\])/.test(text) ||
    /(?:^|\n)(?:\/|[A-Za-z]:[\\/])\S/.test(text)
  )
}
