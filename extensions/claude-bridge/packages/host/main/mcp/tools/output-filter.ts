import vm from 'node:vm'

const TIME_LIMIT_MS = 1000

/** Keep the lines of `text` that match `pattern`. The pattern comes from the model:
 * one that backtracks without end is stopped, and all lines are shown with a note. */
export function filterLines(text: string, pattern: string): { text: string; note?: string } {
  let regex: RegExp
  try {
    regex = new RegExp(pattern)
  } catch {
    return { text, note: 'The filter is not a valid regular expression: all lines are shown.' }
  }
  try {
    const kept: string = vm.runInNewContext(
      "text.split('\\n').filter((line) => regex.test(line)).join('\\n')",
      { text, regex },
      { timeout: TIME_LIMIT_MS },
    )
    return { text: kept }
  } catch {
    return { text, note: 'The filter took too long on this output and was stopped: all lines are shown.' }
  }
}