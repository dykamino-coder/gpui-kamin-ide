import { expect, it } from 'vitest'
import { agySignInAnswer, antigravitySignInLinks } from './antigravity-sign-in-link'

it('does not mistake partial documentation links or regional errors for sign-in prompts', () => {
  const line = 'User location is not supported. Visit https://antigravity.google/docs/faq/'
  for (let i = 1; i <= line.length; i++) expect(antigravitySignInLinks(line.slice(0, i))).toEqual([])
})

it.each([
  'https://accounts.google.com/o/oauth2/auth?client_id=fixture',
  'https://antigravity.google/auth',
  'https://antigravity.google/cli/oauth-callback?state=fixture',
  'https://antigravity.google/signin?code=fixture',
])('recognizes a login prompt following documentation: %s', (url) => {
  expect(antigravitySignInLinks('https://antigravity.google/docs/faq/\r\nSign in: ' + url)).toEqual([url])
})

it.each([
  ['Signed in as someone@example.test\r\n', true],
  ["Command failed: agy login --status\nError: not signed in; run 'agy login' to sign in\n", false],
  ['Error: could not verify saved credentials: Post "https://oauth2.example.test/token": network is unreachable', null],
  ['Error: failed to load saved credentials: failed to unmarshal token: unexpected end of JSON input', null],
  ['', null],
])('reads agy login --status: %j', (output, signedIn) => {
  expect(agySignInAnswer(output)).toBe(signedIn)
})
