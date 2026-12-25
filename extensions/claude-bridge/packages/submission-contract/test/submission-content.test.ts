import { expect, it } from 'vitest'
import { hasSubmissionContent } from '../index.js'

it('takes typed text or one or more attachments with no text, nothing else', () => {
  expect(hasSubmissionContent('hello', 0)).toBe(true)
  expect(hasSubmissionContent('', 1)).toBe(true)
  expect(hasSubmissionContent('  \n ', 3)).toBe(true)
  expect(hasSubmissionContent('', 0)).toBe(false)
  expect(hasSubmissionContent(' \n\t', 0)).toBe(false)
})
