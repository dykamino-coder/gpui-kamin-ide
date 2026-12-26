/** How the composer shows its text: agy 1.5.30 counts the lines of a longer one.
 *  FAKE: the placeholder of a long single line; how agy shows that is not known. */
export function composerText(line) {
  if (line.includes('\n')) return `[Pasted text #1 +${line.split('\n').length} lines]`
  return line.length > 80 ? '[Pasted text #1]' : line
}

// Decode one key at a time so CSI markers can span PTY reads and Alt+M can share one with other keys. A bracketed
// paste is one edit, including internal line breaks, and never presses Enter.
export function composerInput() {
  let escape = ''
  let paste = null
  return (char, line, cursor) => {
    if (escape === '\x1b' && char === 'm' && paste === null) {
      escape = ''
      return '\x1bm'
    }
    if (escape === '\x1b' && char !== '[' && char !== 'O') escape = ''
    if (escape) {
      escape += char
      if (escape === '\x1b[' || escape === '\x1bO' || !/[A-Za-z~]/.test(char)) return
      const key = escape
      escape = ''
      if (key === '\x1b[200~') paste = ''
      if (key === '\x1b[201~' && paste !== null) {
        const text = paste.replace(/\r\n?/g, '\n')
        paste = null
        return {
          line: line.slice(0, cursor) + text + line.slice(cursor),
          cursor: cursor + text.length,
          echo: composerText(text),
        }
      }
      if (paste !== null) return
      const movement = /^(?:\[(\d*)|O)([CD])$/.exec(key.slice(1))
      if (movement) {
        const step = Number(movement[1] || 1) * (movement[2] === 'C' ? 1 : -1)
        cursor = Math.max(0, Math.min(line.length, cursor + step))
      } else if (key === '\x1b[H' || key === '\x1bOH') cursor = 0
      else if (key === '\x1b[F' || key === '\x1bOF') cursor = line.length
      return { line, cursor }
    }
    if (char === '\x1b') escape = char
    else if (paste === null) return char
    else if (char >= ' ' || '\r\n\t'.includes(char)) paste += char
  }
}
