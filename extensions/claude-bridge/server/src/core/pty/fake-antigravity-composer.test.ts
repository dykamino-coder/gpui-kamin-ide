import { expect, it } from 'vitest'
import { composerInput } from '../../../test-support/composer-input.mjs'

/** What the fake CLI's composer holds, and the Alt+M keys it took, after these reads of its input. */
function typed(...reads: string[]) {
  const input = composerInput()
  let line = ''
  let cursor = 0
  let steers = 0
  for (const char of reads.join('')) {
    const edit = input(char, line, cursor)
    if (edit === '\x1bm') steers++
    else if (typeof edit === 'string') line += edit
    else if (edit) ({ line, cursor } = edit)
  }
  return { line, steers }
}

it('reads Alt+M as a key also when a loaded host hands over several keys at once', () => {
  const paste = '\x1b[200~remember harbour\x1b[201~'
  expect(typed(paste, '\x1bm')).toEqual({ line: 'remember harbour', steers: 1 })
  expect(typed(paste, '\x1bm\r')).toEqual({ line: 'remember harbour\r', steers: 1 })
  expect(typed(paste, 'm')).toEqual({ line: 'remember harbourm', steers: 0 })
})
