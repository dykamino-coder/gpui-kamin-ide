import { expect, it } from 'vitest'
import { errorText } from '../error-text'

it('says the message of an error and the text of anything else', () => {
  expect(errorText(new TypeError('no such file'))).toBe('no such file')
  expect(errorText('refused')).toBe('refused')
  expect(errorText(undefined)).toBe('undefined')
})
