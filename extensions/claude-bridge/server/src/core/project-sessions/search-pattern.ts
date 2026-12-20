import { isAscii } from 'node:buffer'
import { ArgError } from './args'

const MAX_PATTERN = 256
const SNIPPETS_PER_ENTRY = 3
const MAX_COUNTED = 1000

function snippet(text: string, at: number, len: number, context: number): string {
  const from = Math.max(0, at - context)
  const to = Math.min(text.length, at + len + context)
  return (from > 0 ? '…' : '') + text.slice(from, to).replace(/\s+/g, ' ') + (to < text.length ? '…' : '')
}

export function findSnippets(re: RegExp, text: string, context: number) {
  re.lastIndex = 0
  const snippets: string[] = []
  let count = 0
  for (let m = re.exec(text); m && count < MAX_COUNTED; m = re.exec(text)) {
    count++
    if (snippets.length < SNIPPETS_PER_ENTRY) snippets.push(snippet(text, m.index, m[0].length, context))
    if (m[0].length === 0) re.lastIndex++
  }
  return { count, snippets }
}

/**
 * Patterns run on the shared server's event loop, so constructs with
 * catastrophic backtracking are refused instead of timed out: backreferences
 * and any quantified group that itself contains a quantifier or alternation.
 */
export function compileSearch(query: string, isRegex: boolean, caseSensitive: boolean): RegExp {
  const flags = caseSensitive ? 'g' : 'gi'
  if (!isRegex) return new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
  if (query.length > MAX_PATTERN) throw new ArgError(`regex longer than ${MAX_PATTERN} chars`)
  if (/\\[1-9]|\\k</.test(query)) throw new ArgError('regex backreferences are not supported')
  const stack: Array<{ risky: boolean }> = []
  let lastClosedRisky = false
  for (let i = 0; i < query.length; i++) {
    const ch = query[i]!
    if (ch === '\\') {
      i++
      lastClosedRisky = false
      continue
    }
    if (ch === '[') {
      const close = query.indexOf(']', i + 1)
      i = close === -1 ? query.length : close
      lastClosedRisky = false
      continue
    }
    const quant = ch === '*' || ch === '+' || ch === '{' || ch === '?'
    if (quant && lastClosedRisky && ch !== '?') {
      throw new ArgError(
        'regex with a repeated group that itself repeats or alternates is not supported (backtracking risk)',
      )
    }
    if (ch === '(') stack.push({ risky: false })
    else if (ch === ')') {
      const g = stack.pop()
      lastClosedRisky = !!g?.risky
      if (g?.risky && stack.length > 0) stack[stack.length - 1]!.risky = true
      continue
    } else if ((ch === '*' || ch === '+' || ch === '{' || ch === '|') && stack.length > 0) {
      stack[stack.length - 1]!.risky = true
    }
    lastClosedRisky = false
  }
  try {
    return new RegExp(query, flags)
  } catch (e) {
    throw new ArgError(`invalid regex: ${e instanceof Error ? e.message : String(e)}`)
  }
}

// Renderer labels contain only ASCII letters. A missing UTF-8 continuation
// byte rules out a literal hit. Any collision goes through the normal search.
// /i has more equivalences than lower/upper pairs (e.g. Greek final sigma).
// Use the same non-Unicode regexp semantics as compileSearch on BMP letters.
let bmp: string | undefined
function lastBytes(letter: string, sensitive: boolean): number[] {
  if (sensitive) return [Buffer.from(letter).at(-1)!]
  if (!bmp) {
    const units = Buffer.allocUnsafe(2 * 65536)
    for (let i = 0; i < 65536; i++) units.writeUInt16LE(i, i * 2)
    bmp = units.toString('utf16le')
  }
  return [...new Set(bmp.match(new RegExp(letter, 'gi'))!.map((c) => Buffer.from(c).at(-1)!))]
}

export function literalBytes(query: string, sensitive: boolean) {
  const word = query.match(/(?:(?=[^\x00-\x7f])\p{L})+/u)?.[0]
  if (!word) return undefined
  const letters = Array.from(word)
  const middle = letters[Math.floor(letters.length / 2)]!
  if (middle.length > 1) return (part: Buffer) => !isAscii(part) || part.includes(92)
  const bytes = lastBytes(middle, sensitive)
  const last = letters.at(-1)!
  const tail = last !== middle && last.length === 1 ? lastBytes(last, sensitive) : null
  return (part: Buffer, split = false) => {
    // JSON escapes can supply either letter. Across fragments the backslash
    // may be the very last byte, before the 'u' in the next read.
    if (part.includes(92) && (split || part.includes('\\u'))) return true
    if (isAscii(part)) return false
    if (!bytes.some((byte) => part.includes(byte))) return false
    // Two letters may fall into separate fragments, so only require both
    // inside complete rows or windows containing those rows.
    return split || !tail || tail.some((byte) => part.includes(byte))
  }
}

// Only reject a raw row when a word from the query must also occur on disk.
// Rendering can join blocks, insert labels and reformat JSON. Escaped Unicode
// and hidden context boundaries require checking the decoded body instead.
const labels =
  'image thinking redacted result error compact boundary trigger pretokens undefined true false null object infinity'

export function literalPrefilter(query: string, caseSensitive: boolean) {
  const words = query.match(/[a-zA-Z_а-яА-ЯёЁ]{3,}/g)?.filter((part) => !labels.includes(part.toLowerCase()))
  if (!words?.length) return null
  const flags = caseSensitive ? '' : 'i'
  let first = new RegExp(words[0]!, flags)
  let second = words.at(-1) !== words[0] ? new RegExp(words.at(-1)!, flags) : null
  // Test at most two independent words. A word that excluded the last row
  // goes first, so repeated boilerplate rarely costs two scans per row.
  return {
    test(raw: string) {
      if (first.test(raw)) {
        if (!second || second.test(raw)) return true
        const previous = first
        first = second
        second = previous
      }
      return raw.includes('\\u') || raw.includes('<!-- bridge-context')
    },
  }
}
