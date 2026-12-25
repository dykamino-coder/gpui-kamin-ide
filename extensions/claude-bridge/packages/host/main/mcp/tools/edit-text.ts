export const EDIT_SIZE_ERROR = 'Edited file exceeds the size limit.'

// Curly-quote normalization for fuzzy string matching in Edit
const LEFT_SINGLE_CURLY_QUOTE = '\u2018'
const RIGHT_SINGLE_CURLY_QUOTE = '\u2019'
const LEFT_DOUBLE_CURLY_QUOTE = '\u201C'
const RIGHT_DOUBLE_CURLY_QUOTE = '\u201D'

function normalizeQuotes(str: string): string {
  return str
    .replaceAll(LEFT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(RIGHT_SINGLE_CURLY_QUOTE, "'")
    .replaceAll(LEFT_DOUBLE_CURLY_QUOTE, '"')
    .replaceAll(RIGHT_DOUBLE_CURLY_QUOTE, '"')
}

// Decide if a quote character at the given position is opening or closing —
// opening when preceded by whitespace, start-of-string, or opening punctuation.
// Closing otherwise. Mirrors CLI's `isOpeningContext` heuristic.
function isOpeningContext(chars: string[], index: number): boolean {
  if (index === 0) return true
  const prev = chars[index - 1]
  return (
    prev === ' ' || prev === '\t' || prev === '\n' || prev === '\r' ||
    prev === '(' || prev === '[' || prev === '{' ||
    prev === '—' || prev === '–' // em/en dash
  )
}

// Replace ASCII " with curly variants based on open/close context.
function applyCurlyDoubleQuotes(str: string): string {
  const chars = [...str]
  const out: string[] = []
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === '"') {
      out.push(isOpeningContext(chars, i) ? LEFT_DOUBLE_CURLY_QUOTE : RIGHT_DOUBLE_CURLY_QUOTE)
    } else {
      out.push(chars[i]!)
    }
  }
  return out.join('')
}

// Replace ASCII ' with curly variants. Treats apostrophes inside contractions
// (`don't`, `it's`) as right-single-curly to match standard typography.
function applyCurlySingleQuotes(str: string): string {
  const chars = [...str]
  const out: string[] = []
  for (let i = 0; i < chars.length; i++) {
    if (chars[i] === "'") {
      const prev = i > 0 ? chars[i - 1] : undefined
      const next = i < chars.length - 1 ? chars[i + 1] : undefined
      const prevIsLetter = prev !== undefined && /\p{L}/u.test(prev)
      const nextIsLetter = next !== undefined && /\p{L}/u.test(next)
      if (prevIsLetter && nextIsLetter) {
        out.push(RIGHT_SINGLE_CURLY_QUOTE)
      } else {
        out.push(isOpeningContext(chars, i) ? LEFT_SINGLE_CURLY_QUOTE : RIGHT_SINGLE_CURLY_QUOTE)
      }
    } else {
      out.push(chars[i]!)
    }
  }
  return out.join('')
}

// When the fuzzy curly-quote matcher found `actualOldString` (containing
// curly typography) but the model supplied straight quotes in old_string,
// echo the same curly typography into new_string so the edit preserves the
// file's style. Without this we silently downgrade ‘ ’ “ ” → ' ' " ".
function preserveQuoteStyle(
  oldString: string,
  actualOldString: string,
  newString: string,
): string {
  if (oldString === actualOldString) return newString
  const hasDouble =
    actualOldString.includes(LEFT_DOUBLE_CURLY_QUOTE) ||
    actualOldString.includes(RIGHT_DOUBLE_CURLY_QUOTE)
  const hasSingle =
    actualOldString.includes(LEFT_SINGLE_CURLY_QUOTE) ||
    actualOldString.includes(RIGHT_SINGLE_CURLY_QUOTE)
  if (!hasDouble && !hasSingle) return newString
  let out = newString
  if (hasDouble) out = applyCurlyDoubleQuotes(out)
  if (hasSingle) out = applyCurlySingleQuotes(out)
  return out
}

function isCrlfFile(content: string): boolean {
  let crlf = 0
  let lf = 0
  for (let idx = content.indexOf('\n'); idx !== -1; idx = content.indexOf('\n', idx + 1)) {
    if (idx > 0 && content.charCodeAt(idx - 1) === 13) crlf++
    else lf++
  }
  return crlf > lf
}

type Eol = '\n' | '\r\n'
interface Match { old: string; eol: Eol; index: number }

function locate(content: string, old: string, crlf: boolean): Match | null {
  const lf = old.replaceAll('\r\n', '\n')
  const windows = lf.replaceAll('\n', '\r\n')
  const variants: [string, Eol][] = []
  if (crlf && windows !== old) variants.push([windows, '\r\n'])
  variants.push([old, crlf ? '\r\n' : '\n'])
  if (lf !== old) variants.push([lf, '\n'])
  if (!crlf && windows !== old && windows !== lf) variants.push([windows, '\r\n'])
  for (const [needle, eol] of variants) {
    const index = content.indexOf(needle)
    if (index !== -1) return { old: needle, eol, index }
  }
  if (!/["'‘’“”]/.test(old)) return null
  const normalized = normalizeQuotes(content)
  for (const [needle, eol] of variants) {
    const index = normalized.indexOf(normalizeQuotes(needle))
    if (index !== -1) return { old: content.slice(index, index + needle.length), eol, index }
  }
  return null
}

function lineEndingAfter(content: string, start: number, end: number): string {
  if (start && content[start - 1] !== '\n') return ''
  if (content.startsWith('\r\n', end)) return '\r\n'
  return content[end] === '\n' ? '\n' : ''
}

/** A single literal edit. Return an error before touching the file on ambiguity. */
export function editText(
  content: string, before: string, after: string, all: boolean, encoding: 'utf8' | 'utf16le', spareBytes: number,
): { text: string } | { error: string } {
  if (!before) return content.trim() ? { error: 'Cannot create new file - file already exists.' } : { text: after }
  const multiline = before.includes('\n') || after.includes('\n')
  const found = locate(content, before, multiline && isCrlfFile(content))
  if (!found) return { error: 'String to replace not found in file.\nString: ' + before }
  const { old, eol, index } = found
  const end = index + old.length
  const next = content.indexOf(old, end)
  if (!all && next >= 0) {
    let count = 1
    for (let i = next; i >= 0; i = content.indexOf(old, i + old.length)) count++
    return { error: 'Found ' + count + ' matches of the string to replace, but replace_all is false. To replace all occurrences, ' +
      'set replace_all to true. To replace only one occurrence, please provide more context to uniquely identify the instance.\n' +
      'String: ' + before }
  }
  const toEol = (s: string) => multiline ? s.replace(/\r?\n/g, eol) : s
  const replacement = preserveQuoteStyle(toEol(before), old, toEol(after))
  // Count non-overlapping matches only when expansion could exceed the byte
  // budget. Measure the actual typography and line endings in the file codec.
  const growth = Buffer.byteLength(replacement, encoding) - Buffer.byteLength(old, encoding)
  if (growth > 0 && growth * Math.floor(content.length / old.length) > spareBytes) {
    let left = Math.floor(spareBytes / growth)
    for (let i = index; i >= 0; i = content.indexOf(old, i + old.length)) {
      if (--left < 0) return { error: EDIT_SIZE_ERROR }
    }
  }
  const deleting = !after && !old.endsWith('\n')
  if (next < 0) {
    const skip = deleting ? lineEndingAfter(content, index, end).length : 0
    return { text: content.slice(0, index) + replacement + content.slice(end + skip) }
  }
  // Keep a bounded batch of slices. A callback per match in replaceAll or
  // retaining millions of small slices can cost far more than the file.
  const chunks: string[] = []
  const pieces: string[] = []
  let start = 0
  for (let i = index; i >= 0; i = content.indexOf(old, start)) {
    if (i > start) pieces.push(content.slice(start, i))
    start = i + old.length
    if (deleting) start += lineEndingAfter(content, i, start).length
    else if (replacement) pieces.push(replacement)
    if (pieces.length >= 4096) {
      chunks.push(pieces.join(''))
      pieces.length = 0
    }
  }
  pieces.push(content.slice(start))
  chunks.push(pieces.join(''))
  return { text: chunks.join('') }
}
