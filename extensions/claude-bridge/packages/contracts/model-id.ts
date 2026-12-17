/** A model id or alias that is safe to type into the CLI prompt: no control
 *  characters or spaces, so it can never submit a second line. Covers
 *  `claude-sonnet-4-6`, `opus[1m]`, `us.anthropic.…-v1:0`, gateway ids. */
export function isSafeModelId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/[\]-]{0,159}$/.test(value)
}
