import path from 'node:path'

/** A lexical check. A caller following links must check their targets too.
 *  The root itself gives '', a path outside (including another drive) gives null. */
export function relativeWithin(root: string, candidate: string): string | null {
  const rel = path.relative(root, candidate)
  return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? null : rel
}

export function isInside(root: string, candidate: string): boolean {
  return relativeWithin(root, candidate) !== null
}
