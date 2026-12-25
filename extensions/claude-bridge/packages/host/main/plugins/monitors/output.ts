const MAX_LINE_CHARS = 64 * 1024

/** Splits process output into lines as it arrives and returns the unfinished
 *  one, which stays bounded when the program never ends its line. */
export function consumeMonitorOutput(previous: string, chunk: string, emit: (line: string) => void): string {
  const lines = (previous + chunk).split('\n')
  const rest = lines.pop()!
  for (const raw of lines) {
    const line = raw.replace(/\r$/, '')
    if (!line) continue
    emit(line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}\n[monitor] line truncated` : line)
  }
  if (rest.length <= MAX_LINE_CHARS) return rest
  emit(`${rest.slice(0, MAX_LINE_CHARS)}\n[monitor] unterminated line truncated`)
  return ''
}
