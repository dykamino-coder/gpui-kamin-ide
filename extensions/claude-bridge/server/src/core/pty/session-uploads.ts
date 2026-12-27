import path from 'node:path'
import { manifestLayout } from '../conversation/manifest'

export const uploadDirectory = (root: string) => path.join(root, '.bridge-uploads')

/** The first engine may have received uploads before this chat had a
 * shared directory. Long messages and display receipts follow the same
 * segments, including a return to a previously active engine. */
export function uploadRoots(roots: string | readonly string[]): string[] {
  if (typeof roots !== 'string') return [...new Set(roots)]
  const segments = manifestLayout(roots)?.segments ?? []
  return [...new Set([roots, ...segments.map((segment) => segment.settingsDir)])]
}
