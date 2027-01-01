import { isAscii } from 'node:buffer'
import { ArgError } from './args'
import { errorText } from '@kamin/bridge-contracts/error-text'
import { escapeRegex } from '@kamin/bridge-contracts/escape-regex'

export function compileSearch(query: string, isRegex: boolean, caseSensitive: boolean): RegExp {
  const flags = caseSensitive ? 'g' : 'gi'
  if (!isRegex) return new RegExp(escapeRegex(query), flags)
  try {
    return new RegExp(query, flags)
  } catch (e) {
    throw new ArgError(`invalid regex: ${errorText(e)}`)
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
