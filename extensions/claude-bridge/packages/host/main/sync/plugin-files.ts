import fs from 'fs'
import path from 'path'
import { componentText } from './component-resources'
import { walkComponentTree } from './component-walk'

const MAX_TEXT_FILE_BYTES = 100_000

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(candidate))
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel))
}

export function safeResolve(root: string, ref: string): string | null {
  const resolved = path.isAbsolute(ref) ? path.resolve(ref) : path.resolve(root, ref)
  return isInside(root, resolved) ? resolved : null
}

export function manifestPathRefs(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.filter((v): v is string => typeof v === 'string')
  return []
}

export async function readText(filePath: string, component = false): Promise<string | undefined> {
  try {
    const stat = await fs.promises.stat(filePath)
    if (!stat.isFile() || stat.size > MAX_TEXT_FILE_BYTES) return undefined
    return component ? await componentText(filePath, stat) : await fs.promises.readFile(filePath, 'utf-8')
  } catch {
    return undefined
  }
}

export async function walkFiles(root: string, accept: (filePath: string) => boolean): Promise<string[]> {
  const out: string[] = []
  await walkComponentTree(root, true, (entry, full) => {
    if (entry.isFile() && accept(full)) out.push(full)
  })
  return out.sort()
}
