/** What the keys of a terminal add to a line: `\x7f` rubs out, a sequence adds nothing. */
export function written(before: string, keys: string): string {
  const sequence = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[PX^_][^\x1b]*\x1b\\|O?[ -~])/g
  let line = Array.from(before)
  for (const key of keys.replace(sequence, '').replace(/\r\n?/g, '\n')) {
    if (key === '\x7f') line = line.slice(0, -1)
    else if (key >= ' ' || key === '\n' || key === '\t') line.push(key)
  }
  return line.join('')
}
