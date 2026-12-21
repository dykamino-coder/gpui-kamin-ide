// A region error, an ordinary reply or echoed input can link to the docs.
// The PTY can split a URL after any character. Match the OAuth endpoint
// or an authentication route, never the bare Antigravity domain.
export function hasAntigravitySignInLink(tail: string): boolean {
  return /https:\/\/(?:accounts\.google\.com\/|antigravity\.google\/(?:[a-z0-9_-]+\/)*(?:auth|oauth|login|sign-?in|device|authorize|link-account)(?:[/?#_-]|$))/i.test(
    tail,
  )
}
