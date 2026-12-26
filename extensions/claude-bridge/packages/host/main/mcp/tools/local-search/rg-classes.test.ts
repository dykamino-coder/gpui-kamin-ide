import { describe, expect, it } from 'vitest'
import { lineMatcher } from './rg-regex'

describe('character classes and lazy counts of a ripgrep pattern', () => {
  it.each([
    ['[abc]', 'b', true], ['[abc]', 'a', true], ['[abc]', 'x', false],
    ['[^abc]', 'x', true], ['[^abc]', 'abc', false], ['^[a-c]+$', 'cab', true], ['^[a-c]+$', 'cad', false],
    ['^[\\d_]+$', '1_2', true], ['^[\\d_]+$', '1-2', false],
    ['^a{2}?$', 'aa', true], ['^a{2}?$', 'a?', false], ['^a{2,3}?b$', 'aaab', true], ['^a+?b$', 'aab', true],
  ])('%s on %j: %s', (pattern, line, matches) => {
    expect(lineMatcher(pattern, false)!.test(line)).toBe(matches)
  })
})
