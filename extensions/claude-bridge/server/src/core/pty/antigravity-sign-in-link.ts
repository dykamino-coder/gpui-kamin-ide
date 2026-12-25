import { stripVTControlCharacters } from 'node:util'

// A region error, an ordinary reply or echoed input can link to the docs.
// The PTY can split a URL after any character. Match the OAuth endpoint
// or an authentication route, never the bare Antigravity domain.
const LINK =
  /https:\/\/(?:accounts\.google\.com\/|antigravity\.google\/(?:[a-z0-9_-]+\/)*(?:auth|oauth|login|sign-?in|device|authorize|link-account)(?:[/?#_-]|$))[^\s\x1b"'<>)\]]*/gi

/** The Google sign-in links in agy's console output, as far as they arrived. */
export const antigravitySignInLinks = (output: string): string[] => output.match(LINK) ?? []

/** What `agy login --status` said (agy 1.6.1): signed in, signed out, or null
 *  when it could not tell, as without a connection to Google ("Error: could not
 *  verify saved credentials: …"). */
export function agySignInAnswer(output: string): boolean | null {
  const answer = stripVTControlCharacters(output).trim().split(/\r?\n/).at(-1) ?? ''
  if (/^Signed in as \S.+/i.test(answer)) return true
  return /^Error: not signed in(?:;|$)/i.test(answer) ? false : null
}
