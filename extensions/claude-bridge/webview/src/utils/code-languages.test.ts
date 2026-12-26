import { describe, expect, it } from 'vitest'
import common from 'highlight.js/lib/common'
import { CODE_LANGUAGES, highlightCode } from './code-languages'

type Mode = Record<string, unknown>

/** Every language a grammar hands a part of the text to. */
function insideOf(grammar: Mode, seen = new Set<unknown>(), found = new Set<string>()): Set<string> {
  if (seen.has(grammar)) return found
  seen.add(grammar)
  for (const name of [grammar.subLanguage ?? []].flat()) found.add(String(name))
  for (const part of Object.values(grammar)) if (part && typeof part === 'object') insideOf(part as Mode, seen, found)
  return found
}

describe('the languages of code blocks', () => {
  it('are the common set, with its other names and inner languages', () => {
    expect(Object.keys(CODE_LANGUAGES).sort()).toEqual(common.listLanguages().sort())
    for (const [name, [grammar, aliases = '', inside = '']] of Object.entries(CODE_LANGUAGES)) {
      const described = grammar(common) as unknown as Mode
      expect(aliases.split(' ').filter(Boolean), name).toEqual(described.aliases ?? [])
      const known = [...insideOf(described)].filter((inner) => common.getLanguage(inner))
      expect(inside.split(' ').filter(Boolean).sort(), name).toEqual(known.sort())
    }
  })

  it('leave a name they do not know alone', () => {
    expect(highlightCode('a', 'no-such-language')).toBeNull()
    expect(highlightCode('a', 'constructor')).toBeNull()
  })
})
