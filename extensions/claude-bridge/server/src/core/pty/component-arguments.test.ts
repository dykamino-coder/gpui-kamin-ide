import { describe, expect, it } from 'vitest'
import { argumentNames, splitArguments, substituteArguments } from './component-arguments'

// Expected values are what Claude Code CLI 2.1.336 produces for the same body
// and command line (its argument splitter and placeholder substitution).
describe('command arguments as Claude Code fills them', () => {
  it.each<[string, string, string[], string]>([
    // body, arguments, header `arguments` names, expected
    ['A=[$1] ALL=[$ARGUMENTS]', '"two words" tail', [], 'A=[tail] ALL=["two words" tail]'],
    ['[$0][$1][$2]', 'one two three', [], '[one][two][three]'],
    ['[$0][$1]', `"double quoted" 'single quoted'`, [], '[double quoted][single quoted]'],
    ['[$0][$1][$2]', 'only', [], '[only][$1][$2]'],
    ['[$ARGUMENTS[0]][$ARGUMENTS[3]]', 'x y', [], '[x][$ARGUMENTS[3]]'],
    ['[$0][$ARGUMENTS]', '', [], '[$0][]'],
    ['[$what][$who]', 'file.txt "the team"', ['what', 'who'], '[file.txt][the team]'],
    ['[$what][$who]', 'file.txt', ['what', 'who'], '[file.txt][]'],
    ['[$whatever][$what]', 'a', ['what'], '[$whatever][a]'],
    ['[$0]', 'a"b c"d', [], '[ab cd]'],
    ['[$0][$1]', 'a\\ b c', [], '[a b][c]'],
    ['[$0]', '{"k": "v"}', [], '[{"k":]'],
    ['[$0][$1]', '"open quote', [], '["open quote][$1]'],
    ['cost \\$1 and $1', 'a b', [], 'cost $1 and b'],
    ['[$1]', '$0 x', [], '[x]'],
    ['[$0]', '$1 x', [], '[$1]'],
    ['no placeholder', 'some args', [], 'no placeholder\n\nARGUMENTS: some args'],
    ['no placeholder', '', [], 'no placeholder'],
    ['[$10][$1]', 'a b c d e f g h i j k', [], '[k][b]'],
  ])('%s with %j', (body, args, names, expected) => {
    expect(substituteArguments(body, args, names)).toBe(expected)
  })

  it('splits like a shell line', () => {
    expect(splitArguments('  a  "b c"\t\'d\' ""  ')).toEqual(['a', 'b c', 'd', ''])
    expect(splitArguments('x\ny')).toEqual(['x', 'y'])
  })

  it('reads header argument names as a list or a spaced string', () => {
    expect(argumentNames(['what', '', '2', 'who'])).toEqual(['what', 'who'])
    expect(argumentNames('what who')).toEqual(['what', 'who'])
    expect(argumentNames(undefined)).toEqual([])
  })
})
