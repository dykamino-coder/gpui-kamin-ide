// agy 1.5.20 reports authenticating while loading or refreshing its token.
// Without a token file that state asks for sign-in; otherwise only its start
// deadline refuses the chat. Overrides are reset by the test fixture.
export let signInGraceMs: number | undefined
export function setAntigravitySignInGraceForTests(ms: number | undefined): void {
  signInGraceMs = ms
}

// Upper bound of each wait while Bridge loads its tools at agy's first prompt.
export let mcpLoadMs: number | undefined
export function setAntigravityMcpLoadLimitForTests(ms: number | undefined): void {
  mcpLoadMs = ms
}
