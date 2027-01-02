import { expect, it } from 'vitest'
import { describeSelection, editorContext } from './file-selection'

const one = (text: string) => ({ path: '/a.ts', startLine: 1, endLine: 900, text })

it('tells of one large selection that the host cut, as it does of several', () => {
  const cut = one(`${'x'.repeat(40_000)}\n… [truncated]`)
  expect(describeSelection(cut)).toEqual({ label: 'L1-L900', lines: 900, chars: 40_000, truncated: true })
  // The model reads the mark in the text itself.
  expect(JSON.parse(editorContext(cut)).textInSelectedRange).toBe(cut.text)
  expect(describeSelection(one('x'.repeat(40_000)))).toMatchObject({ chars: 40_000, truncated: false })
})