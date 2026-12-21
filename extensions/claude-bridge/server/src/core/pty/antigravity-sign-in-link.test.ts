import { expect, it } from 'vitest'
import { hasAntigravitySignInLink } from './antigravity-sign-in-link'

it('does not mistake partial documentation links or regional errors for sign-in prompts', () => {
  const line = 'User location is not supported. Visit https://antigravity.google/docs/faq/'
  for (let i = 1; i <= line.length; i++) expect(hasAntigravitySignInLink(line.slice(0, i))).toBe(false)
})

it.each([
  'https://accounts.google.com/o/oauth2/auth?client_id=fixture',
  'https://antigravity.google/auth',
  'https://antigravity.google/cli/oauth-callback?state=fixture',
  'https://antigravity.google/signin?code=fixture',
])('recognizes a login prompt following documentation: %s', (url) => {
  expect(hasAntigravitySignInLink('https://antigravity.google/docs/faq/\r\nSign in: ' + url)).toBe(true)
})
