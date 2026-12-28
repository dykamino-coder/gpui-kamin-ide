import type { RegisteredHook } from './types'

// The CLI honors once in skill frontmatter (handled natively), never in
// user, project or plugin settings. Keep declarations intact for client verification.
export function sessionOnce({ handler, source }: RegisteredHook) {
  return handler.once === true && (source.kind === 'library' || source.kind === 'bridge')
}
