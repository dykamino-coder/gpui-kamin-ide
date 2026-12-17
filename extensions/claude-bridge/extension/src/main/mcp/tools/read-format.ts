import { WARN_READ_BYTES, errorResult, textResult, type McpResult } from '@kamin/bridge-host/main/mcp/tools/fs-shared'
import { MAX_LINE_LENGTH, type LineWindow } from './read-range'

/** Native Read's size format: one decimal, a trailing `.0` dropped. */
export function formatKb(bytes: number): string {
  const [value, unit] = bytes >= 1024 * 1024 ? [bytes / 1024 / 1024, 'MB'] : [bytes / 1024, 'KB']
  return `${value.toFixed(1).replace(/\.0$/, '')}${unit}`
}

function displayLine(line: string): string {
  const text = line.endsWith('\r') ? line.slice(0, -1) : line
  if (text.length <= MAX_LINE_LENGTH) return text
  // A cut between the halves of a surrogate pair would corrupt the last character.
  const last = text.charCodeAt(MAX_LINE_LENGTH - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? MAX_LINE_LENGTH - 1 : MAX_LINE_LENGTH
  return text.slice(0, end) + '... [truncated]'
}

export function formatRead(view: LineWindow, offset: number, showTotal: boolean): McpResult {
  if (!view.lines.length) {
    return textResult(
      '<system-reminder>Warning: the file exists but is shorter than the provided offset (' + (offset + 1) + '). ' +
        'The file has ' + view.total() + ' lines.</system-reminder>',
    )
  }
  const end = offset + view.lines.length
  const lines = view.lines.map((line, i) => (offset + i + 1) + '\t' + displayLine(line))
  if (showTotal && view.more) {
    lines.push('\n<system-reminder>Showing lines ' + (offset + 1) + '-' + end + ' of ' + view.total() +
      '. Use offset/limit to read the rest.</system-reminder>')
  }
  const formatted = lines.join('\n')
  const bytes = Buffer.byteLength(formatted)
  if (bytes > WARN_READ_BYTES) {
    return errorResult(
      'Lines ' + (offset + 1) + '-' + end + ' are ' + formatKb(bytes) + ' of text, more than ' + formatKb(WARN_READ_BYTES) +
        ' per read. Read fewer lines with a smaller limit, or use Grep to find the part you need.',
    )
  }
  return textResult(formatted)
}
